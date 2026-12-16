-- 191: partial deposit refunds. A deposit can be refunded in part (for example €150 kept for
-- damage, €850 given back). refunded_amount records what went back; refund_status 'refunded' still
-- means the refund is done. Deposits refunded before 191 count as refunded in full.
--   update_payment 'refunded': optional p_amount (0 < amount <= paid), default all of it.
--   payment_system_mark 'card_refunded': p_amount = Stripe's amount_refunded (capped at what was paid).
--   get_guest_payments: also returns refunded_amount.
BEGIN;

ALTER TABLE public.booking_payments ADD COLUMN IF NOT EXISTS refunded_amount numeric(12,2)
  CHECK (refunded_amount IS NULL OR refunded_amount >= 0);
UPDATE public.booking_payments SET refunded_amount = paid_amount
 WHERE refund_status = 'refunded' AND refunded_amount IS NULL;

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
    -- 191: 'refunded' takes the amount given back (default: all of it); the rest is kept.
    IF p_action = 'refunded' AND p_amount IS NOT NULL AND (p_amount <= 0 OR round(p_amount, 2) > v_p.paid_amount) THEN
      RAISE EXCEPTION 'bad_amount' USING ERRCODE = '22023';
    END IF;
    UPDATE public.booking_payments SET
      refund_status = CASE WHEN p_action = 'refunded' THEN 'refunded' ELSE 'to_refund' END,
      refunded_at = CASE WHEN p_action = 'refunded' THEN now() ELSE NULL END,
      refunded_amount = CASE WHEN p_action = 'refunded' THEN coalesce(round(p_amount, 2), paid_amount) ELSE NULL END
    WHERE id = v_p.id RETURNING * INTO v_p;
  ELSE
    RAISE EXCEPTION 'bad_action' USING ERRCODE = '22023';
  END IF;
  RETURN v_p;
END;
$$;
REVOKE ALL ON FUNCTION public.update_payment(uuid, text, numeric, date, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_payment(uuid, text, numeric, date, text, text) TO authenticated;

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
    -- 191: p_amount = everything Stripe has refunded on this charge so far (a repeat event sets the same value).
    IF v_p.kind = 'deposit' THEN
      UPDATE public.booking_payments SET refund_status = 'refunded', refunded_at = now(),
        refunded_amount = least(coalesce(round(p_amount, 2), paid_amount), paid_amount)
      WHERE id = v_p.id RETURNING * INTO v_p;
    END IF;
  ELSE
    RAISE EXCEPTION 'bad_action' USING ERRCODE = '22023';
  END IF;
  RETURN v_p;
END;
$$;
REVOKE ALL ON FUNCTION public.payment_system_mark(uuid, text, numeric, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.payment_system_mark(uuid, text, numeric, text) TO service_role;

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
               'invoice_sent', p.invoice_status = 'sent', 'refund_status', p.refund_status,
               'refunded_amount', p.refunded_amount)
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

COMMIT;
