-- Migration 161: guest payments, part 1 (approve, then the guest pays).
-- Agreed with Kevin 2026-12-11:
--   * Each company sets its own terms (company_settings): first payment as a % / fixed amount /
--     100%, days to pay it, the balance X days before pickup (existing final_payment_due_days),
--     late bookings pay in full (existing final_payment_urgent_days), default method (bank
--     transfer or cash), IBAN / BIC / account name, the e-mail that gets "issue the tax invoice"
--     notices, and "we send our own invoice" mode. Staff can change amount / due date per booking.
--   * Security deposit: amount (per van optional, vehicles.deposit_amount), taken at handover
--     (existing checklist), by bank transfer before pickup (a "deposit" payment, no tax invoice,
--     refund tracked after return), or none.
--   * booking_payments: one row per payment request (pro forma PF-2027-0001, numbered per
--     company per year). Staff read their own company's rows; every change goes through the
--     functions below, which check the caller's company. Cancelling a booking cancels its unpaid
--     requests.
--   * CamperFlow never issues tax invoices: on "Received" the company is told to issue one
--     (push + e-mail from the app), and staff mark it sent.
--   * Guests see their payments only with the booking's secret token (get_guest_payments).
--   * Push: payment_received (to managers) and payment_overdue (DB-timed, run_push_notifications).
-- No service-role key. Rollback: supabase/rollback/161_rollback.sql

BEGIN;

-- ── 1. Settings ──────────────────────────────────────────────────────────────
ALTER TABLE public.company_settings
  ADD COLUMN IF NOT EXISTS payments_enabled        boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS payment_iban            text CHECK (payment_iban IS NULL OR char_length(payment_iban) <= 40),
  ADD COLUMN IF NOT EXISTS payment_bic             text CHECK (payment_bic IS NULL OR char_length(payment_bic) <= 15),
  ADD COLUMN IF NOT EXISTS payment_account_name    text CHECK (payment_account_name IS NULL OR char_length(payment_account_name) <= 120),
  ADD COLUMN IF NOT EXISTS payment_first_kind      text NOT NULL DEFAULT 'percent' CHECK (payment_first_kind IN ('percent', 'fixed', 'full')),
  ADD COLUMN IF NOT EXISTS payment_first_value     numeric(12,2) NOT NULL DEFAULT 50 CHECK (payment_first_value > 0),
  ADD COLUMN IF NOT EXISTS payment_first_due_days  integer NOT NULL DEFAULT 3 CHECK (payment_first_due_days BETWEEN 0 AND 60),
  ADD COLUMN IF NOT EXISTS payment_default_method  text NOT NULL DEFAULT 'transfer' CHECK (payment_default_method IN ('transfer', 'cash')),
  ADD COLUMN IF NOT EXISTS payment_own_invoice     boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS payment_invoice_email   text CHECK (payment_invoice_email IS NULL OR char_length(payment_invoice_email) <= 200),
  ADD COLUMN IF NOT EXISTS deposit_method          text NOT NULL DEFAULT 'none' CHECK (deposit_method IN ('none', 'handover', 'transfer')),
  ADD COLUMN IF NOT EXISTS deposit_amount          numeric(12,2) CHECK (deposit_amount IS NULL OR deposit_amount >= 0),
  ADD COLUMN IF NOT EXISTS deposit_due_days        integer NOT NULL DEFAULT 7 CHECK (deposit_due_days BETWEEN 0 AND 90);

ALTER TABLE public.vehicles
  ADD COLUMN IF NOT EXISTS deposit_amount numeric(12,2) CHECK (deposit_amount IS NULL OR deposit_amount >= 0);

COMMENT ON COLUMN public.company_settings.payments_enabled IS 'Guest payment requests (pro forma) on (161).';
COMMENT ON COLUMN public.vehicles.deposit_amount IS 'Security deposit for this van; NULL = the company default (161).';

-- ── 2. Payment requests ──────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.booking_payments (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id     uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  booking_id     uuid NOT NULL REFERENCES public.bookings(id) ON DELETE CASCADE,
  number         text NOT NULL,
  kind           text NOT NULL CHECK (kind IN ('first', 'balance', 'full', 'deposit', 'custom')),
  method         text NOT NULL DEFAULT 'transfer' CHECK (method IN ('transfer', 'cash')),
  amount         numeric(12,2) NOT NULL CHECK (amount > 0),
  currency       text NOT NULL DEFAULT 'EUR' CHECK (char_length(currency) = 3),
  due_date       date,
  status         text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'partly_paid', 'paid', 'cancelled')),
  paid_amount    numeric(12,2) NOT NULL DEFAULT 0 CHECK (paid_amount >= 0),
  paid_at        timestamptz,
  paid_by        uuid REFERENCES public.staff_profiles(profile_id) ON DELETE SET NULL,
  invoice_status text NOT NULL DEFAULT 'none' CHECK (invoice_status IN ('none', 'to_send', 'sent')),
  invoice_path   text,
  invoice_sent_at timestamptz,
  refund_status  text CHECK (refund_status IS NULL OR refund_status IN ('to_refund', 'refunded')),
  refunded_at    timestamptz,
  emailed_at     timestamptz,
  note           text CHECK (note IS NULL OR char_length(note) <= 500),
  created_by     uuid REFERENCES public.staff_profiles(profile_id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  cancelled_at   timestamptz,
  UNIQUE (company_id, number)
);
CREATE INDEX IF NOT EXISTS booking_payments_booking_idx ON public.booking_payments (booking_id);
CREATE INDEX IF NOT EXISTS booking_payments_open_idx ON public.booking_payments (company_id, due_date)
  WHERE status IN ('requested', 'partly_paid');

ALTER TABLE public.booking_payments ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Staff read own company payments" ON public.booking_payments;
CREATE POLICY "Staff read own company payments" ON public.booking_payments
  FOR SELECT TO authenticated
  USING (company_id = (SELECT public.current_staff_company_id()));
-- No insert / update / delete policies: changes go through the functions below.
REVOKE ALL ON public.booking_payments FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.booking_payments FROM authenticated;
GRANT SELECT ON public.booking_payments TO authenticated;

-- Pro forma numbers: per company per year, e.g. PF-2027-0001.
CREATE TABLE IF NOT EXISTS public.payment_number_counters (
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  year       integer NOT NULL,
  last_no    integer NOT NULL DEFAULT 0,
  PRIMARY KEY (company_id, year)
);
ALTER TABLE public.payment_number_counters ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.payment_number_counters FROM PUBLIC, anon, authenticated;

-- ── 3. Staff functions ───────────────────────────────────────────────────────
-- Internal: the caller's staff profile, and whether they may manage (admin / can_manage).
CREATE OR REPLACE FUNCTION public.payment_staff()
RETURNS TABLE (profile_id uuid, company_id uuid, manager boolean)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT sp.profile_id, sp.company_id, (sp.role = 'admin' OR sp.can_manage)
    FROM public.staff_profiles sp
   WHERE sp.auth_user_id = auth.uid() AND sp.active
   LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.payment_staff() FROM PUBLIC, anon, authenticated;

-- Create a payment request for a booking of the caller's company (managers).
CREATE OR REPLACE FUNCTION public.create_payment_request(
  p_booking_id uuid, p_kind text, p_amount numeric, p_due_date date,
  p_method text DEFAULT NULL, p_note text DEFAULT NULL
)
RETURNS public.booking_payments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_staff record;
  v_booking record;
  v_settings record;
  v_year integer;
  v_no integer;
  v_row public.booking_payments;
BEGIN
  SELECT * INTO v_staff FROM public.payment_staff();
  IF v_staff.company_id IS NULL OR NOT v_staff.manager THEN
    RAISE EXCEPTION 'no_permission' USING ERRCODE = '42501';
  END IF;
  SELECT b.id, b.company_id, b.status INTO v_booking
    FROM public.bookings b WHERE b.id = p_booking_id AND b.company_id = v_staff.company_id;
  IF v_booking.id IS NULL THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002'; END IF;
  IF v_booking.status = 'cancelled' THEN RAISE EXCEPTION 'booking_cancelled' USING ERRCODE = 'P0001'; END IF;
  IF p_kind NOT IN ('first', 'balance', 'full', 'deposit', 'custom') THEN RAISE EXCEPTION 'bad_kind' USING ERRCODE = '22023'; END IF;
  IF p_amount IS NULL OR p_amount <= 0 OR p_amount > 1000000 THEN RAISE EXCEPTION 'bad_amount' USING ERRCODE = '22023'; END IF;

  SELECT cs.booking_currency, cs.payment_default_method INTO v_settings
    FROM public.company_settings cs WHERE cs.id = v_staff.company_id;

  v_year := extract(year FROM (now() AT TIME ZONE public.company_tz(v_staff.company_id)))::integer;
  INSERT INTO public.payment_number_counters AS c (company_id, year, last_no)
  VALUES (v_staff.company_id, v_year, 1)
  ON CONFLICT (company_id, year) DO UPDATE SET last_no = c.last_no + 1
  RETURNING last_no INTO v_no;

  INSERT INTO public.booking_payments (company_id, booking_id, number, kind, method, amount, currency, due_date, note, created_by)
  VALUES (v_staff.company_id, p_booking_id, 'PF-' || v_year || '-' || lpad(v_no::text, 4, '0'), p_kind,
          coalesce(nullif(p_method, ''), v_settings.payment_default_method, 'transfer'),
          round(p_amount, 2), coalesce(v_settings.booking_currency, 'EUR'), p_due_date, nullif(trim(p_note), ''), v_staff.profile_id)
  RETURNING * INTO v_row;
  RETURN v_row;
END;
$$;
REVOKE ALL ON FUNCTION public.create_payment_request(uuid, text, numeric, date, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_payment_request(uuid, text, numeric, date, text, text) TO authenticated;

-- Change a payment request of the caller's company:
--   received (any staff, e.g. cash at handover; p_amount = amount received, adds up),
--   edit (managers, unpaid only: p_amount / p_due_date / p_method), cancel (managers, unpaid only),
--   emailed (sent to the guest), invoice_sent (p_path = uploaded PDF, optional),
--   refund_due / refunded (deposits).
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
    IF p_method IS NOT NULL AND p_method NOT IN ('transfer', 'cash') THEN RAISE EXCEPTION 'bad_method' USING ERRCODE = '22023'; END IF;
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

-- A cancelled booking cancels its unpaid requests.
CREATE OR REPLACE FUNCTION public.cancel_booking_payments()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.booking_payments SET status = 'cancelled', cancelled_at = now()
   WHERE booking_id = NEW.id AND company_id = NEW.company_id
     AND status = 'requested' AND paid_amount = 0;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.cancel_booking_payments() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS bookings_cancel_payments ON public.bookings;
CREATE TRIGGER bookings_cancel_payments
  AFTER UPDATE OF status ON public.bookings
  FOR EACH ROW
  WHEN (NEW.status = 'cancelled' AND OLD.status IS DISTINCT FROM 'cancelled')
  EXECUTE FUNCTION public.cancel_booking_payments();

-- ── 4. Guest view (needs the booking's own secret token, not the group token) ──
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
  LEFT JOIN public.company_settings cs ON cs.id = b.company_id
  LEFT JOIN public.vehicles v ON v.id = b.vehicle_id AND v.company_id = b.company_id
  WHERE b.booking_number = p_code
    AND p_token IS NOT NULL
    AND b.guest_access_token = p_token
$$;
REVOKE ALL ON FUNCTION public.get_guest_payments(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_guest_payments(text, uuid) TO anon, authenticated;

-- ── 5. Push: payment received, payment overdue ───────────────────────────────
INSERT INTO public.notification_types (key, default_enabled, default_audience, sort_order) VALUES
  ('payment_received', true, ARRAY['admins','managers'], 170),
  ('payment_overdue',  true, ARRAY['admins','managers'], 180)
ON CONFLICT (key) DO NOTHING;

-- Overdue: an unpaid request past its due date on a live booking; once, at 09:00 company time.
CREATE OR REPLACE FUNCTION public.queue_payment_overdue_pushes(p_company_id uuid DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_total integer := 0;
  r record;
BEGIN
  IF auth.uid() IS NOT NULL
     AND (p_company_id IS NULL OR p_company_id IS DISTINCT FROM public.current_staff_company_id()) THEN
    RAISE EXCEPTION 'no_permission' USING ERRCODE = '42501';
  END IF;

  FOR r IN
    SELECT p.id, p.company_id, p.booking_id, p.number, p.amount - p.paid_amount AS open_amount, p.currency,
           p.due_date, b.booking_number, public.company_tz(p.company_id) AS tz
      FROM public.booking_payments p
      JOIN public.bookings b ON b.id = p.booking_id AND b.company_id = p.company_id
     WHERE (p_company_id IS NULL OR p.company_id = p_company_id)
       AND p.status IN ('requested', 'partly_paid')
       AND p.due_date IS NOT NULL
       AND b.status IN ('confirmed', 'on_rent')
       AND p.due_date < (now() AT TIME ZONE public.company_tz(p.company_id))::date
       AND p.due_date >= (now() AT TIME ZONE public.company_tz(p.company_id))::date - 30
  LOOP
    v_total := v_total + public.push_enqueue(
      r.company_id, 'payment_overdue', 'payment_overdue:' || r.id,
      jsonb_build_object('payment_id', r.id, 'booking_id', r.booking_id, 'booking_number', r.booking_number,
                         'number', r.number, 'amount', r.open_amount, 'currency', r.currency,
                         'due_date', r.due_date, 'path', '/staff/bookings/' || r.booking_id),
      GREATEST(((now() AT TIME ZONE r.tz)::date + time '09:00') AT TIME ZONE r.tz,
               public.notification_daytime_from(r.tz)));
  END LOOP;
  RETURN v_total;
END;
$$;
REVOKE ALL ON FUNCTION public.queue_payment_overdue_pushes(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.queue_payment_overdue_pushes(uuid) TO authenticated;

-- The job: as in 160, plus queue_payment_overdue_pushes.
CREATE OR REPLACE FUNCTION public.run_push_notifications()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.queue_missed_handover_pushes(NULL);
  PERFORM public.queue_booking_reminder_pushes(NULL);
  PERFORM public.queue_compliance_pushes(NULL);
  PERFORM public.queue_guest_reminder_pushes(NULL);
  PERFORM public.queue_contract_balance_pushes(NULL);
  PERFORM public.queue_plan_trial_pushes(NULL);
  PERFORM public.queue_payment_overdue_pushes(NULL);

  DELETE FROM public.push_outbox WHERE created_at < now() - interval '30 days';
  DELETE FROM public.guest_push_outbox WHERE created_at < now() - interval '30 days';
  DELETE FROM public.guest_push_subscriptions s
  USING public.bookings b
  WHERE b.id = s.booking_id
    AND (b.status = 'cancelled' OR b.return_at < now() - interval '7 days');

  IF EXISTS (SELECT 1 FROM public.push_outbox
              WHERE status IN ('queued','sending') AND not_before <= now())
     OR EXISTS (SELECT 1 FROM public.guest_push_outbox
              WHERE status IN ('queued','sending') AND not_before <= now()) THEN
    PERFORM public.push_wake_delivery();
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.run_push_notifications() FROM PUBLIC, anon, authenticated;

COMMIT;
