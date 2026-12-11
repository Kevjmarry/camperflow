-- Rollback for migration 162 (guest payments parts 2 and 3). Restores update_payment and
-- get_guest_payments as in 161, removes the server-only and Connect functions and the columns.
-- Card payments recorded with method 'card' are set back to 'transfer' first (the 161 check).

BEGIN;

DROP FUNCTION IF EXISTS public.get_guest_card_checkout(text, uuid, uuid);
DROP FUNCTION IF EXISTS public.set_company_connect(text, text);
DROP FUNCTION IF EXISTS public.payment_system_mark(uuid, text, numeric, text);
DROP FUNCTION IF EXISTS public.payment_system_create(uuid, uuid, text, numeric, date, text);

UPDATE public.booking_payments SET method = 'transfer' WHERE method = 'card';
ALTER TABLE public.booking_payments DROP CONSTRAINT IF EXISTS booking_payments_method_check;
ALTER TABLE public.booking_payments ADD CONSTRAINT booking_payments_method_check CHECK (method IN ('transfer', 'cash'));
ALTER TABLE public.booking_payments
  DROP COLUMN IF EXISTS reminded_at,
  DROP COLUMN IF EXISTS reminder_count,
  DROP COLUMN IF EXISTS stripe_session_id,
  DROP COLUMN IF EXISTS stripe_payment_ref;
ALTER TABLE public.companies
  DROP COLUMN IF EXISTS stripe_connect_account_id,
  DROP COLUMN IF EXISTS stripe_connect_status;
ALTER TABLE public.company_settings
  DROP COLUMN IF EXISTS payment_auto_balance,
  DROP COLUMN IF EXISTS payment_card_enabled,
  DROP COLUMN IF EXISTS payment_card_scope;

-- As in 161:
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

COMMIT;
