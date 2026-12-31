-- Rollback for 237_bookings_stay_in_step.sql.
-- Puts back: get_guest_payments (230), guest_push_still_relevant (127), the five text-patched
-- functions (each [237] change replaced by the original text), the request overlap rule for
-- waiting + approved requests (097), and removes 237's triggers and their functions.
-- Not undone: the one-time tidy (F) and any payments A1 cancelled; those had no live booking or
-- were unpaid normal-price requests on a special arrangement.
-- Note: putting back the 097 overlap rule fails if two approved requests overlap by then (allowed
-- after 237); cancel one of them first.

BEGIN;

ALTER TABLE public.booking_extras DROP COLUMN IF EXISTS stay_units;

DROP TRIGGER IF EXISTS trg_bookings_free_stay_cancel_payments ON public.bookings;
DROP FUNCTION IF EXISTS public.bookings_free_stay_cancel_payments();
DROP TRIGGER IF EXISTS trg_bookings_reset_pickup_reminder ON public.bookings;
DROP FUNCTION IF EXISTS public.bookings_reset_pickup_reminder();
DROP TRIGGER IF EXISTS trg_bookings_uncancel_request ON public.bookings;
DROP FUNCTION IF EXISTS public.bookings_uncancel_request();

-- get_guest_payments: definition from 230_audit_db_fixes.sql.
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
      -- [230] as staff see it: none on a special arrangement unless asked for; foreign-guest deposit.
      'amount', CASE WHEN b.free_stay AND NOT coalesce(b.free_stay_deposit, false) THEN 0
                     ELSE public.deposit_for_country(coalesce(v.deposit_amount, cs.deposit_amount), cs.deposit_foreign_amount,
                                                     cs.deposit_home_countries, br.country) END,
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
  LEFT JOIN public.booking_renters br ON br.booking_id = b.id AND br.company_id = b.company_id
  WHERE b.booking_number = p_code
    AND p_token IS NOT NULL
    AND b.guest_access_token = p_token
$$;
REVOKE ALL ON FUNCTION public.get_guest_payments(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_guest_payments(text, uuid) TO anon, authenticated;

-- guest_push_still_relevant: definition from 127_guest_push.sql.
CREATE OR REPLACE FUNCTION public.guest_push_still_relevant(p_type text, p_booking_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT CASE
    WHEN p_type = 'guest_checkin_reminder' THEN EXISTS (
      SELECT 1 FROM public.bookings b
      WHERE b.id = p_booking_id AND b.status = 'confirmed'
        AND NOT EXISTS (SELECT 1 FROM public.booking_renters br
                         WHERE br.booking_id = b.id AND br.submitted_at IS NOT NULL))
    WHEN p_type = 'guest_pickup_tomorrow' THEN EXISTS (
      SELECT 1 FROM public.bookings b WHERE b.id = p_booking_id AND b.status = 'confirmed')
    WHEN p_type IN ('guest_return_tomorrow','guest_staff_reply') THEN EXISTS (
      SELECT 1 FROM public.bookings b WHERE b.id = p_booking_id AND b.status IN ('confirmed','on_rent','completed'))
    ELSE true
  END
$$;
REVOKE ALL ON FUNCTION public.guest_push_still_relevant(text, uuid) FROM PUBLIC, anon, authenticated;

-- Request overlap rule as in 097: waiting and approved requests.
ALTER TABLE public.booking_requests DROP CONSTRAINT IF EXISTS booking_requests_no_overlap;
ALTER TABLE public.booking_requests ADD CONSTRAINT booking_requests_no_overlap EXCLUDE USING gist (
  vehicle_id WITH =,
  daterange(pickup_date, return_date, '[)') WITH &&
) WHERE (status IN ('pending', 'confirmed'));

-- Text patches back: each [237] replacement becomes the original text again.
DO $do$
DECLARE
  item record;
  fn   oid;
  def  text;
BEGIN
  FOR item IN
    SELECT * FROM (VALUES
      (1, 'get_widget_request_options',
       $a$r.status = 'confirmed' OR (r.status = 'pending' AND r.expires_at > now())$a$,
       $r$r.status = 'pending' AND r.expires_at > now() /* [237] an approved request's booking holds its dates */$r$),
      (2, 'submit_booking_request',
       $a$r.status IN ('pending', 'confirmed')$a$,
       $r$r.status = 'pending' /* [237] an approved request's booking holds its dates */$r$),
      (3, 'confirm_booking_request',
       $a$v_number := 'BK-'$a$,
       $r$IF EXISTS (SELECT 1 FROM public.bookings b2 WHERE b2.company_id = v_req.company_id AND b2.vehicle_id = v_req.vehicle_id AND b2.status NOT IN ('draft', 'cancelled') AND tstzrange(b2.pickup_at, b2.return_at, '[)') && tstzrange(v_pickup_at, v_return_at, '[)'))
     OR EXISTS (SELECT 1 FROM public.vehicle_blocks k WHERE k.company_id = v_req.company_id AND k.vehicle_id = v_req.vehicle_id AND daterange((k.start_at AT TIME ZONE v_tz)::date, ((k.end_at - interval '1 microsecond') AT TIME ZONE v_tz)::date + 1, '[)') && daterange(v_req.pickup_date, v_req.return_date, '[)')) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'dates_taken'); /* [237] exact times + blocked dates */
  END IF;
  v_number := 'BK-'$r$),
      (4, 'confirm_instant_request',
       $a$RAISE;$a$,
       $r$IF SQLSTATE = '23P01' THEN /* [237] time clash: keep the payment step, staff refund */
      UPDATE public.booking_requests SET instant_issue = 'dates_taken' WHERE id = v_req.id;
      RETURN jsonb_build_object('ok', false, 'error', 'dates_taken');
    END IF;
    RAISE;$r$),
      (5, 'push_still_relevant',
       $a$ELSE true$a$,
       $r$WHEN p_type = 'payment_overdue' THEN EXISTS ( /* [237] still open on a live booking */
      SELECT 1 FROM public.booking_payments bp
      JOIN public.bookings bk ON bk.id = bp.booking_id AND bk.company_id = bp.company_id
      WHERE bp.id = (p_payload->>'payment_id')::uuid
        AND bp.status IN ('requested', 'partly_paid')
        AND bk.status IN ('confirmed', 'on_rent'))
    ELSE true$r$)
    ) AS t(step, fname, anchor, repl)
    ORDER BY step
  LOOP
    SELECT CASE WHEN count(*) = 1 THEN min(p.oid) END INTO fn
      FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
     WHERE ns.nspname = 'public' AND p.proname = item.fname;
    IF fn IS NULL THEN
      RAISE EXCEPTION '237 rollback: expected exactly one public.% function', item.fname;
    END IF;
    def := pg_get_functiondef(fn);
    IF position(item.repl IN def) = 0 THEN
      RAISE EXCEPTION '237 rollback: % does not have the [237] change', item.fname;
    END IF;
    EXECUTE replace(def, item.repl, item.anchor);
  END LOOP;
END
$do$;

COMMIT;
