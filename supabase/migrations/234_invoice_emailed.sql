-- Migration 234: record whether the tax invoice PDF was really e-mailed to the guest
-- (Kevin 2026-12-29).
--
-- The booking page lists the e-mails each payment sent (payment request, reminder, tax invoice) with a
-- View link. "Tax invoice sent" (invoice_status 'sent', invoice_sent_at) is the same whether the PDF
-- was e-mailed, only saved (the "E-mail it to the guest" tick off) or sent by the company itself
-- ("I sent it myself"). Now:
--   1. booking_payments.invoice_emailed_at: set only when the PDF e-mail went out. Older rows stay NULL
--      (not known).
--   2. update_payment: new action 'invoice_emailed' (managers, own company, only once the invoice is
--      'sent'). Live definition from 230_audit_db_fixes.sql otherwise unchanged; grants unchanged.
-- No data change. No new SECURITY DEFINER function; no service-role key.
--
-- Rollback: supabase/rollback/234_rollback.sql

BEGIN;

ALTER TABLE public.booking_payments ADD COLUMN IF NOT EXISTS invoice_emailed_at timestamptz;
COMMENT ON COLUMN public.booking_payments.invoice_emailed_at IS 'When the uploaded tax invoice PDF was e-mailed to the guest; NULL = not e-mailed or not known (234).';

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
    -- [230] nothing more on a paid payment, and never more than what is left to pay.
    IF v_p.status = 'paid' THEN RAISE EXCEPTION 'already_paid' USING ERRCODE = 'P0001'; END IF;
    IF p_amount IS NULL OR p_amount <= 0 THEN RAISE EXCEPTION 'bad_amount' USING ERRCODE = '22023'; END IF;
    IF round(p_amount, 2) > round(v_p.amount - v_p.paid_amount, 2) THEN
      RAISE EXCEPTION 'over_remaining' USING ERRCODE = 'P0001';
    END IF;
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
  ELSIF p_action = 'invoice_emailed' THEN
    -- [234] the uploaded tax invoice PDF really went to the guest by e-mail (set by the upload route).
    IF v_p.invoice_status <> 'sent' THEN RAISE EXCEPTION 'invoice_not_sent' USING ERRCODE = 'P0001'; END IF;
    UPDATE public.booking_payments SET invoice_emailed_at = now() WHERE id = v_p.id RETURNING * INTO v_p;
  ELSIF p_action IN ('refund_due', 'refunded') THEN
    -- [230] also a row waiting for a refund (paid twice by card, payment_system_mark).
    IF (v_p.kind <> 'deposit' AND v_p.refund_status IS NULL) OR v_p.paid_amount <= 0 THEN
      RAISE EXCEPTION 'not_a_paid_deposit' USING ERRCODE = 'P0001';
    END IF;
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

COMMIT;
