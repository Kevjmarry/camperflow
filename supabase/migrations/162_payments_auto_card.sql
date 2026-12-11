-- Migration 162: guest payments, parts 2 and 3.
-- Agreed with Kevin 2026-12-11 (late):
--   * Part 2: the balance request goes out automatically X days before pickup (company switch,
--     on by default once payments are on), by a nightly server job that uses the service-role
--     key (approved by Kevin for this job). Unpaid requests: managers get the payment_overdue
--     push (161) and decide every time (send a reminder, give more time, cancel); nothing goes to
--     the guest and nothing is cancelled automatically.
--     If the first payment is still open when the balance goes out, one e-mail lists both.
--   * Part 3: card payments through Stripe Connect. Each company connects its OWN Stripe
--     account (stripe_connect_account_id on companies: set only by the server after Stripe
--     onboarding; staff cannot change it, 085 column grants). Card can be offered to all
--     guests or only to guests outside the EU (cheaper; transfer stays the default).
--     A paid card payment is marked received by the Stripe webhook (service role).
--   * The service-role functions below are for the nightly job and the webhook only
--     (EXECUTE revoked from PUBLIC, anon and authenticated).
-- Rollback: supabase/rollback/162_rollback.sql

BEGIN;

-- ── 1. Settings and columns ──────────────────────────────────────────────────
ALTER TABLE public.company_settings
  ADD COLUMN IF NOT EXISTS payment_auto_balance    boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS payment_card_enabled    boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS payment_card_scope      text NOT NULL DEFAULT 'non_eu' CHECK (payment_card_scope IN ('all', 'non_eu'));

ALTER TABLE public.companies
  ADD COLUMN IF NOT EXISTS stripe_connect_account_id text,
  ADD COLUMN IF NOT EXISTS stripe_connect_status     text NOT NULL DEFAULT 'none' CHECK (stripe_connect_status IN ('none', 'pending', 'active'));
COMMENT ON COLUMN public.companies.stripe_connect_account_id IS
  'The company''s own Stripe account for guest card payments (162). Set by the server only.';

ALTER TABLE public.booking_payments
  ADD COLUMN IF NOT EXISTS reminded_at        timestamptz,
  ADD COLUMN IF NOT EXISTS reminder_count     integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS stripe_session_id  text,
  ADD COLUMN IF NOT EXISTS stripe_payment_ref text;
ALTER TABLE public.booking_payments DROP CONSTRAINT IF EXISTS booking_payments_method_check;
ALTER TABLE public.booking_payments ADD CONSTRAINT booking_payments_method_check CHECK (method IN ('transfer', 'cash', 'card'));

-- ── 2. update_payment: as in 161, plus 'card' as a method and 'reminded' (staff reminder) ──
CREATE OR REPLACE FUNCTION public.update_payment(
  p_payment_id uuid, p_action text, p_amount numeric DEFAULT NULL, p_due_date date DEFAULT NULL,
  p_method text DEFAULT NULL, p_path text DEFAULT NULL
)
RETURNS public.booking_payments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_staff record;
  v_p public.booking_payments;
  v_own_invoice boolean;
  v_paid numeric;
  v_number text;
BEGIN
  SELECT * INTO v_staff FROM public.payment_staff();
  IF v_staff.company_id IS NULL THEN RAISE EXCEPTION 'no_permission' USING ERRCODE = '42501'; END IF;
  SELECT * INTO v_p FROM public.booking_payments
   WHERE id = p_payment_id AND company_id = v_staff.company_id FOR UPDATE;
  IF v_p.id IS NULL THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002'; END IF;
  IF p_action <> 'received' AND NOT v_staff.manager THEN
    RAISE EXCEPTION 'no_permission' USING ERRCODE = '42501';
  END IF;
  IF p_method IS NOT NULL AND p_method NOT IN ('transfer', 'cash', 'card') THEN RAISE EXCEPTION 'bad_method' USING ERRCODE = '22023'; END IF;

  IF p_action = 'received' THEN
    IF v_p.status = 'cancelled' THEN RAISE EXCEPTION 'cancelled' USING ERRCODE = 'P0001'; END IF;
    IF p_amount IS NULL OR p_amount <= 0 THEN RAISE EXCEPTION 'bad_amount' USING ERRCODE = '22023'; END IF;
    v_paid := round(v_p.paid_amount + p_amount, 2);
    SELECT cs.payment_own_invoice INTO v_own_invoice FROM public.company_settings cs WHERE cs.id = v_staff.company_id;
    UPDATE public.booking_payments SET
      paid_amount = v_paid,
      status = CASE WHEN v_paid >= amount THEN 'paid' ELSE 'partly_paid' END,
      paid_at = now(), paid_by = v_staff.profile_id,
      method = coalesce(nullif(p_method, ''), method),
      invoice_status = CASE WHEN kind = 'deposit' OR coalesce(v_own_invoice, false) THEN invoice_status ELSE 'to_send' END
    WHERE id = v_p.id RETURNING * INTO v_p;
    SELECT b.booking_number INTO v_number FROM public.bookings b WHERE b.id = v_p.booking_id;
    PERFORM public.push_enqueue(v_p.company_id, 'payment_received', 'payment_received:' || v_p.id || ':' || v_paid,
      jsonb_build_object('payment_id', v_p.id, 'booking_id', v_p.booking_id, 'booking_number', v_number,
                         'number', v_p.number, 'amount', p_amount, 'currency', v_p.currency, 'kind', v_p.kind,
                         'path', '/staff/bookings/' || v_p.booking_id),
      NULL, v_staff.profile_id);
  ELSIF p_action = 'edit' THEN
    IF v_p.status <> 'requested' OR v_p.paid_amount > 0 THEN RAISE EXCEPTION 'already_paid' USING ERRCODE = 'P0001'; END IF;
    IF p_amount IS NOT NULL AND (p_amount <= 0 OR p_amount > 1000000) THEN RAISE EXCEPTION 'bad_amount' USING ERRCODE = '22023'; END IF;
    UPDATE public.booking_payments SET
      amount = coalesce(round(p_amount, 2), amount),
      due_date = coalesce(p_due_date, due_date),
      method = coalesce(p_method, method)
    WHERE id = v_p.id RETURNING * INTO v_p;
  ELSIF p_action = 'cancel' THEN
    IF v_p.paid_amount > 0 THEN RAISE EXCEPTION 'already_paid' USING ERRCODE = 'P0001'; END IF;
    UPDATE public.booking_payments SET status = 'cancelled', cancelled_at = now()
    WHERE id = v_p.id RETURNING * INTO v_p;
  ELSIF p_action = 'emailed' THEN
    UPDATE public.booking_payments SET emailed_at = now() WHERE id = v_p.id RETURNING * INTO v_p;
  ELSIF p_action = 'reminded' THEN
    UPDATE public.booking_payments SET reminded_at = now(), reminder_count = reminder_count + 1
    WHERE id = v_p.id RETURNING * INTO v_p;
  ELSIF p_action = 'invoice_sent' THEN
    IF p_path IS NOT NULL AND split_part(p_path, '/', 1) <> v_staff.company_id::text THEN
      RAISE EXCEPTION 'bad_path' USING ERRCODE = '22023';
    END IF;
    UPDATE public.booking_payments SET invoice_status = 'sent', invoice_sent_at = now(),
      invoice_path = coalesce(p_path, invoice_path)
    WHERE id = v_p.id RETURNING * INTO v_p;
  ELSIF p_action IN ('refund_due', 'refunded') THEN
    IF v_p.kind <> 'deposit' OR v_p.paid_amount <= 0 THEN RAISE EXCEPTION 'not_a_paid_deposit' USING ERRCODE = 'P0001'; END IF;
    UPDATE public.booking_payments SET
      refund_status = CASE WHEN p_action = 'refunded' THEN 'refunded' ELSE 'to_refund' END,
      refunded_at = CASE WHEN p_action = 'refunded' THEN now() ELSE NULL END
    WHERE id = v_p.id RETURNING * INTO v_p;
  ELSE
    RAISE EXCEPTION 'bad_action' USING ERRCODE = '22023';
  END IF;
  RETURN v_p;
END;
$$;
REVOKE ALL ON FUNCTION public.update_payment(uuid, text, numeric, date, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_payment(uuid, text, numeric, date, text, text) TO authenticated;

-- ── 3. Server-only functions (nightly job, Stripe webhook) ───────────────────
-- Create a request as the system (no staff user): the nightly balance job.
CREATE OR REPLACE FUNCTION public.payment_system_create(
  p_company_id uuid, p_booking_id uuid, p_kind text, p_amount numeric, p_due_date date, p_method text DEFAULT NULL
)
RETURNS public.booking_payments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_status text;
  v_settings record;
  v_year integer;
  v_no integer;
  v_row public.booking_payments;
BEGIN
  SELECT b.status INTO v_status FROM public.bookings b WHERE b.id = p_booking_id AND b.company_id = p_company_id;
  IF v_status IS NULL THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002'; END IF;
  IF v_status = 'cancelled' THEN RAISE EXCEPTION 'booking_cancelled' USING ERRCODE = 'P0001'; END IF;
  IF p_kind NOT IN ('first', 'balance', 'full', 'deposit', 'custom') THEN RAISE EXCEPTION 'bad_kind' USING ERRCODE = '22023'; END IF;
  IF p_amount IS NULL OR p_amount <= 0 OR p_amount > 1000000 THEN RAISE EXCEPTION 'bad_amount' USING ERRCODE = '22023'; END IF;
  SELECT cs.booking_currency, cs.payment_default_method INTO v_settings FROM public.company_settings cs WHERE cs.id = p_company_id;
  v_year := extract(year FROM (now() AT TIME ZONE public.company_tz(p_company_id)))::integer;
  INSERT INTO public.payment_number_counters AS c (company_id, year, last_no)
  VALUES (p_company_id, v_year, 1)
  ON CONFLICT (company_id, year) DO UPDATE SET last_no = c.last_no + 1
  RETURNING last_no INTO v_no;
  INSERT INTO public.booking_payments (company_id, booking_id, number, kind, method, amount, currency, due_date)
  VALUES (p_company_id, p_booking_id, 'PF-' || v_year || '-' || lpad(v_no::text, 4, '0'), p_kind,
          coalesce(nullif(p_method, ''), v_settings.payment_default_method, 'transfer'),
          round(p_amount, 2), coalesce(v_settings.booking_currency, 'EUR'), p_due_date)
  RETURNING * INTO v_row;
  RETURN v_row;
END;
$$;
REVOKE ALL ON FUNCTION public.payment_system_create(uuid, uuid, text, numeric, date, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.payment_system_create(uuid, uuid, text, numeric, date, text) TO service_role;

-- Mark as the system: emailed / reminded (job or staff reminder), card_session (checkout started),
-- card_paid (Stripe webhook; p_amount, p_ref = payment intent), card_refunded (webhook).
CREATE OR REPLACE FUNCTION public.payment_system_mark(
  p_payment_id uuid, p_action text, p_amount numeric DEFAULT NULL, p_ref text DEFAULT NULL
)
RETURNS public.booking_payments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_p public.booking_payments;
  v_own_invoice boolean;
  v_paid numeric;
  v_number text;
BEGIN
  SELECT * INTO v_p FROM public.booking_payments WHERE id = p_payment_id FOR UPDATE;
  IF v_p.id IS NULL THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002'; END IF;

  IF p_action = 'emailed' THEN
    UPDATE public.booking_payments SET emailed_at = now() WHERE id = v_p.id RETURNING * INTO v_p;
  ELSIF p_action = 'reminded' THEN
    UPDATE public.booking_payments SET reminded_at = now(), reminder_count = reminder_count + 1
    WHERE id = v_p.id RETURNING * INTO v_p;
  ELSIF p_action = 'card_session' THEN
    UPDATE public.booking_payments SET stripe_session_id = left(p_ref, 255) WHERE id = v_p.id RETURNING * INTO v_p;
  ELSIF p_action = 'card_paid' THEN
    IF v_p.status IN ('paid', 'cancelled') OR v_p.stripe_payment_ref = p_ref THEN RETURN v_p; END IF;  -- repeated webhook
    IF p_amount IS NULL OR p_amount <= 0 THEN RAISE EXCEPTION 'bad_amount' USING ERRCODE = '22023'; END IF;
    v_paid := round(v_p.paid_amount + p_amount, 2);
    SELECT cs.payment_own_invoice INTO v_own_invoice FROM public.company_settings cs WHERE cs.id = v_p.company_id;
    UPDATE public.booking_payments SET
      paid_amount = v_paid, method = 'card', stripe_payment_ref = left(p_ref, 255),
      status = CASE WHEN v_paid >= amount THEN 'paid' ELSE 'partly_paid' END,
      paid_at = now(), paid_by = NULL,
      invoice_status = CASE WHEN kind = 'deposit' OR coalesce(v_own_invoice, false) THEN invoice_status ELSE 'to_send' END
    WHERE id = v_p.id RETURNING * INTO v_p;
    SELECT b.booking_number INTO v_number FROM public.bookings b WHERE b.id = v_p.booking_id;
    PERFORM public.push_enqueue(v_p.company_id, 'payment_received', 'payment_received:' || v_p.id || ':' || v_paid,
      jsonb_build_object('payment_id', v_p.id, 'booking_id', v_p.booking_id, 'booking_number', v_number,
                         'number', v_p.number, 'amount', p_amount, 'currency', v_p.currency, 'kind', v_p.kind,
                         'method', 'card', 'path', '/staff/bookings/' || v_p.booking_id));
  ELSIF p_action = 'card_refunded' THEN
    IF v_p.kind = 'deposit' THEN
      UPDATE public.booking_payments SET refund_status = 'refunded', refunded_at = now() WHERE id = v_p.id RETURNING * INTO v_p;
    END IF;
  ELSE
    RAISE EXCEPTION 'bad_action' USING ERRCODE = '22023';
  END IF;
  RETURN v_p;
END;
$$;
REVOKE ALL ON FUNCTION public.payment_system_mark(uuid, text, numeric, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.payment_system_mark(uuid, text, numeric, text) TO service_role;

-- ── 4. Guest view: as in 161, plus whether card payment is offered ───────────
CREATE OR REPLACE FUNCTION public.get_guest_payments(p_code text, p_token uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'reference', b.booking_number,
    'bank', CASE WHEN cs.payments_enabled THEN jsonb_build_object(
      'iban', cs.payment_iban, 'bic', cs.payment_bic,
      'name', coalesce(nullif(cs.payment_account_name, ''), cs.name)) END,
    'own_invoice', coalesce(cs.payment_own_invoice, false),
    'card', CASE WHEN cs.payments_enabled AND cs.payment_card_enabled AND c.stripe_connect_status = 'active'
                 THEN cs.payment_card_scope END,
    'deposit', CASE WHEN cs.deposit_method <> 'none' THEN jsonb_build_object(
      'method', cs.deposit_method,
      'amount', coalesce(v.deposit_amount, cs.deposit_amount),
      'currency', coalesce(cs.booking_currency, 'EUR')) END,
    'payments', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'id', p.id, 'number', p.number, 'kind', p.kind, 'method', p.method,
               'amount', p.amount, 'currency', p.currency, 'due_date', p.due_date,
               'status', p.status, 'paid_amount', p.paid_amount,
               'invoice_sent', p.invoice_status = 'sent', 'refund_status', p.refund_status)
             ORDER BY p.created_at)
        FROM public.booking_payments p
       WHERE p.booking_id = b.id AND p.company_id = b.company_id AND p.status <> 'cancelled'), '[]'::jsonb))
  FROM public.bookings b
  JOIN public.companies c ON c.id = b.company_id
  LEFT JOIN public.company_settings cs ON cs.id = b.company_id
  LEFT JOIN public.vehicles v ON v.id = b.vehicle_id AND v.company_id = b.company_id
  WHERE b.booking_number = p_code
    AND p_token IS NOT NULL
    AND b.guest_access_token = p_token
$$;
REVOKE ALL ON FUNCTION public.get_guest_payments(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_guest_payments(text, uuid) TO anon, authenticated;

-- ── 5. Stripe Connect: the company's own account, and a guest's card checkout ──
-- Admins store their connected account after Stripe onboarding (the server checks it with
-- Stripe first). Only their own company; status none / pending / active.
CREATE OR REPLACE FUNCTION public.set_company_connect(p_account_id text, p_status text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_staff record;
BEGIN
  SELECT * INTO v_staff FROM public.payment_staff();
  IF v_staff.company_id IS NULL OR NOT v_staff.manager THEN RAISE EXCEPTION 'no_permission' USING ERRCODE = '42501'; END IF;
  IF p_status NOT IN ('none', 'pending', 'active') THEN RAISE EXCEPTION 'bad_status' USING ERRCODE = '22023'; END IF;
  IF p_account_id IS NOT NULL AND p_account_id !~ '^acct_[A-Za-z0-9]{6,64}$' THEN RAISE EXCEPTION 'bad_account' USING ERRCODE = '22023'; END IF;
  UPDATE public.companies SET
    stripe_connect_account_id = CASE WHEN p_status = 'none' THEN NULL ELSE p_account_id END,
    stripe_connect_status = p_status
  WHERE id = v_staff.company_id;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.set_company_connect(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_company_connect(text, text) TO authenticated;

-- What a guest's "Pay by card" needs, only with the booking's own secret token and only when
-- the company offers card payment on an active connected account. NULL otherwise.
CREATE OR REPLACE FUNCTION public.get_guest_card_checkout(p_code text, p_token uuid, p_payment_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'account', c.stripe_connect_account_id,
    'scope', cs.payment_card_scope,
    'payment_id', p.id, 'number', p.number, 'kind', p.kind,
    'amount', p.amount - p.paid_amount, 'currency', p.currency,
    'booking_number', b.booking_number, 'company', coalesce(nullif(cs.name, ''), c.name),
    'email', b.customer_email)
  FROM public.bookings b
  JOIN public.companies c ON c.id = b.company_id
  JOIN public.company_settings cs ON cs.id = b.company_id
  JOIN public.booking_payments p ON p.booking_id = b.id AND p.company_id = b.company_id
  WHERE b.booking_number = p_code
    AND p_token IS NOT NULL AND b.guest_access_token = p_token
    AND p.id = p_payment_id
    AND p.status IN ('requested', 'partly_paid')
    AND b.status IN ('confirmed', 'on_rent')
    AND cs.payments_enabled AND cs.payment_card_enabled
    AND c.stripe_connect_status = 'active' AND c.stripe_connect_account_id IS NOT NULL
$$;
REVOKE ALL ON FUNCTION public.get_guest_card_checkout(text, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_guest_card_checkout(text, uuid, uuid) TO anon, authenticated;

COMMIT;
