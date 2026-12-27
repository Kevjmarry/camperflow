-- Rollback 230: puts back the definitions from before 230 (the latest repo definitions) and drops
-- what 230 added. Text patches are taken back out (each must be found the expected number of
-- times, otherwise nothing changes); whole functions are restored from their source migrations.
-- Data is not touched: rows written by 230's new code (paid-twice rows, voucher notes, failure
-- log entries) stay.

BEGIN;

-- ── 1, 9, 12, 14: take the text patches back out ─────────────────────────────
DO $do$
DECLARE
  item record;
  def  text;
  n    int;
BEGIN
  FOR item IN
    SELECT * FROM (VALUES
      (1, 'public.apply_request_discount(uuid, uuid, uuid, numeric, text)', 1,
       $a$discount_amount = round(p_amount, 2)$a$,
       $r$discount_amount = round(least(p_amount, public.request_discount_cap(v_r.id, ARRAY[v_d.id], NULL)), 2) /* [230] at most what this discount can take off */$r$),
      (2, 'public.apply_request_discounts(uuid, uuid, uuid[], numeric, text)', 1,
       $a$discount_amount = round(p_amount, 2)$a$,
       $r$discount_amount = round(least(p_amount, public.request_discount_cap(v_r.id, v_ids, public.rebook_percent(v_r.rebook_booking_id))), 2) /* [230] at most what these discounts can take off */$r$),
      (3, 'public.apply_rebook_discount(uuid, uuid, uuid, numeric)', 1,
       $a$discount_amount = round(p_amount, 2)$a$,
       $r$discount_amount = round(least(p_amount, public.request_discount_cap(v_r.id, '{}'::uuid[], public.rebook_percent(v_b.id))), 2) /* [230] at most the returning-guest % */$r$),
      (4, 'public.guest_save_checkin(text, uuid, jsonb, jsonb)', 1,
       $a$IF v_b.status = 'cancelled' OR v_b.return_at < public.get_company_now(v_b.company_id)$a$,
       $r$IF v_b.status IN ('cancelled', 'on_rent', 'completed') OR EXISTS (SELECT 1 FROM public.contracts k WHERE k.booking_id = v_b.id AND k.status = 'signed') /* [230] trip started / signed contract */ OR v_b.return_at < public.get_company_now(v_b.company_id)$r$),
      (5, 'public.start_instant_request(uuid, uuid, numeric, numeric)', 2,
       $a$now() + interval '30 minutes'$a$,
       $r$now() + interval '35 minutes' /* [230] Stripe page expires after 31 */$r$),
      (6, 'public.confirm_instant_request(uuid, uuid, numeric, numeric, text, text)', 1,
       $a$-- Still free? (The hold may have run out while the guest paid.)$a$,
       '-- [230] Dates blocked on the van (closed dates, iCal import) while the guest paid: taken too, as in submit_booking_request.'
       || E'\n  IF EXISTS ('
       || E'\n    SELECT 1 FROM public.vehicle_blocks k'
       || E'\n     WHERE k.company_id = v_req.company_id AND k.vehicle_id = v_req.vehicle_id'
       || E'\n       AND daterange((k.start_at AT TIME ZONE v_tz)::date,'
       || E'\n                     ((k.end_at - interval ''1 microsecond'') AT TIME ZONE v_tz)::date + 1, ''[)'')'
       || E'\n           && daterange(v_req.pickup_date, v_req.return_date, ''[)'')'
       || E'\n  ) THEN'
       || E'\n    UPDATE public.booking_requests SET instant_issue = ''dates_taken'' WHERE id = v_req.id;'
       || E'\n    RETURN jsonb_build_object(''ok'', false, ''error'', ''dates_taken'');'
       || E'\n  END IF;'
       || E'\n  -- Still free? (The hold may have run out while the guest paid.)'),
      (7, 'public.get_guest_trip_info(text, uuid)', 1,
       $a$'access', CASE WHEN b.guest_access_token = p_token THEN 'owner' ELSE 'group' END,$a$,
       $r$'vehicle_name', (SELECT vh.name FROM public.vehicles vh WHERE vh.id = b.vehicle_id AND vh.company_id = b.company_id) /* [230] */, 'access', CASE WHEN b.guest_access_token = p_token THEN 'owner' ELSE 'group' END,$r$)
    ) AS t(step, fn, expected, anchor, repl)
    ORDER BY step
  LOOP
    def := pg_get_functiondef(item.fn::regprocedure);
    n := (length(def) - length(replace(def, item.repl, ''))) / length(item.repl);
    IF n <> item.expected THEN
      RAISE EXCEPTION 'Rollback 230: % expected % [230] edit(s), found %', item.fn, item.expected, n;
    END IF;
    EXECUTE replace(def, item.repl, item.anchor);
  END LOOP;
END
$do$;

-- ── 3: take the own-company guard back out (same text as 230 built) ──────────
DO $do$
DECLARE
  item    record;
  def     text;
  v_arg   text;
  v_guard text;
  n       int;
BEGIN
  FOR item IN
    SELECT * FROM (VALUES
      ('public.recompute_vehicle_readiness(uuid)', 'recompute_vehicle_readiness', 'vehicles'),
      ('public.ensure_cleaning_checklist_for_booking(uuid)', 'ensure_cleaning_checklist_for_booking', 'bookings'),
      ('public.ensure_mechanical_checklist_for_booking(uuid)', 'ensure_mechanical_checklist_for_booking', 'bookings')
    ) AS t(fn, fname, tbl)
  LOOP
    SELECT CASE WHEN p.proargnames IS NOT NULL AND coalesce(p.proargnames[1], '') <> ''
                THEN quote_ident(item.fname) || '.' || quote_ident(p.proargnames[1]) ELSE '$1' END
      INTO v_arg FROM pg_proc p WHERE p.oid = item.fn::regprocedure;
    v_guard := E'\n  ' || 'IF auth.uid() IS NOT NULL AND EXISTS (SELECT 1 FROM public.' || item.tbl || ' x WHERE x.id = ' || v_arg
            || ' AND x.company_id IS DISTINCT FROM public.current_staff_company_id()) THEN RAISE EXCEPTION ''not_allowed'' USING ERRCODE = ''42501''; END IF; -- [230] own company only';
    def := pg_get_functiondef(item.fn::regprocedure);
    n := (length(def) - length(replace(def, v_guard, ''))) / length(v_guard);
    IF n <> 1 THEN
      RAISE EXCEPTION 'Rollback 230: % expected one [230] guard, found %', item.fn, n;
    END IF;
    EXECUTE replace(def, v_guard, '');
  END LOOP;
END
$do$;

-- ── 1: the cap helper is no longer used ──────────────────────────────────────
DROP FUNCTION IF EXISTS public.request_discount_cap(uuid, uuid[], numeric);

-- ── 2: apply_request_voucher as in 182_voucher_orders.sql ────────────────────

CREATE OR REPLACE FUNCTION public.apply_request_voucher(p_request_id uuid, p_token uuid, p_code text, p_max numeric)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_r record;
  v_v public.vouchers;
BEGIN
  IF p_request_id IS NULL OR p_token IS NULL OR p_max IS NULL OR p_max < 0 OR p_max > 100000 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
  END IF;
  SELECT r.id, r.company_id, r.status, r.created_at, r.voucher_id INTO v_r
    FROM public.booking_requests r
   WHERE r.id = p_request_id AND r.notify_token = p_token
   FOR UPDATE;
  IF NOT FOUND OR v_r.status <> 'pending' OR v_r.voucher_id IS NOT NULL
     OR v_r.created_at < now() - interval '10 minutes' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  IF NOT public.voucher_widget_open(v_r.company_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_valid');
  END IF;
  SELECT * INTO v_v FROM public.voucher_usable(v_r.company_id, p_code);
  IF v_v.id IS NULL THEN RETURN jsonb_build_object('ok', false, 'error', 'not_valid'); END IF;
  UPDATE public.booking_requests SET voucher_id = v_v.id, voucher_max = round(p_max, 2) WHERE id = v_r.id;
  RETURN jsonb_build_object('ok', true);
END;
$$;
REVOKE ALL ON FUNCTION public.apply_request_voucher(uuid, uuid, text, numeric) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.apply_request_voucher(uuid, uuid, text, numeric) TO anon, authenticated;

-- ── 5: no same-company trigger ───────────────────────────────────────────────
DROP TRIGGER IF EXISTS bookings_same_company ON public.bookings;
DROP FUNCTION IF EXISTS public.bookings_same_company();

-- ── 6: vouchers readable by all staff of the company again (181) ─────────────
DROP POLICY IF EXISTS "Managers read own company vouchers" ON public.vouchers;
DROP POLICY IF EXISTS "Staff read own company vouchers" ON public.vouchers;
CREATE POLICY "Staff read own company vouchers" ON public.vouchers
  FOR SELECT TO authenticated
  USING (company_id = (SELECT public.current_staff_company_id()));

-- ── 7: get_guest_payments as in 191_partial_deposit_refund.sql ───────────────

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
DROP FUNCTION IF EXISTS public.deposit_for_country(numeric, numeric, text[], text);
DROP FUNCTION IF EXISTS public.country_iso_code(text);

-- ── 8: get_guest_card_checkout as in 162_payments_auto_card.sql ──────────────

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

-- ── 9: guest_get_checkin as in 195_licence_categories.sql (save: patch taken out above) ─

CREATE OR REPLACE FUNCTION public.guest_get_checkin(p_code text, p_token uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'enabled', public.company_has_addon(b.company_id, 'digital_contracts'),
    'locked', coalesce(r.verified_at IS NOT NULL, false)
              OR b.status::text = 'cancelled' OR b.return_at < public.get_company_now(b.company_id),
    'submitted_at', r.submitted_at,
    'pickup_at', b.pickup_at,
    'timezone', cs.company_timezone,
    -- 195: the licence the van needs, from its maximum weight (B when unknown or up to 3,500 kg).
    'required_licence', CASE WHEN v.max_weight_kg > 7500 THEN 'C'
                             WHEN v.max_weight_kg > 3500 THEN 'C1'
                             ELSE 'B' END,
    'driver_rules', jsonb_build_object(
      'min_age', greatest(cs.driver_min_age, cs.insurer_min_age),
      'max_age', least(cs.driver_max_age, cs.insurer_max_age),
      'min_licence_years', greatest(cs.driver_min_licence_years, cs.insurer_min_licence_years)),
    'renter', CASE WHEN r.booking_id IS NULL THEN
        jsonb_build_object('renter_type', 'individual', 'full_name', b.customer_name,
                           'email', b.customer_email, 'phone', b.customer_phone,
                           'phone_on_whatsapp', NULL)
      ELSE jsonb_build_object(
        'renter_type', r.renter_type, 'full_name', r.full_name, 'street', r.street,
        'postal_code', r.postal_code, 'city', r.city, 'country', r.country,
        'date_of_birth', r.date_of_birth, 'id_document_number', r.id_document_number,
        'phone', r.phone, 'email', r.email, 'company_name', r.company_name,
        'company_ico', r.company_ico, 'company_dic', r.company_dic,
        'company_ic_dph', r.company_ic_dph, 'represented_by', r.represented_by,
        'phone_on_whatsapp', r.phone_on_whatsapp)
      END,
    'drivers', coalesce((
        SELECT jsonb_agg(jsonb_build_object('position', d.position, 'full_name', d.full_name,
                                            'licence_number', d.licence_number,
                                            'date_of_birth', d.date_of_birth,
                                            'licence_issued_on', d.licence_issued_on,
                                            'licence_categories', to_jsonb(d.licence_categories)) ORDER BY d.position)
          FROM public.booking_drivers d WHERE d.booking_id = b.id), '[]'::jsonb)
  )
  FROM public.bookings b
  LEFT JOIN public.booking_renters r ON r.booking_id = b.id
  LEFT JOIN public.company_settings cs ON cs.id = b.company_id
  LEFT JOIN public.vehicles v ON v.id = b.vehicle_id AND v.company_id = b.company_id
  WHERE b.booking_number = p_code
    AND p_token IS NOT NULL
    AND b.guest_access_token = p_token
$$;
REVOKE ALL ON FUNCTION public.guest_get_checkin(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.guest_get_checkin(text, uuid) TO anon, authenticated;

-- ── 10 + 11: update_payment and payment_system_mark as in 191_partial_deposit_refund.sql ─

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

-- ── 11: voucher_system_card_paid as in 184_voucher_card.sql ──────────────────

-- ── 5. Webhook (service role): card paid → valid, as with "Mark paid" ────────
-- Returns {voucher, changed}; a repeated event for the same payment changes nothing.
CREATE OR REPLACE FUNCTION public.voucher_system_card_paid(
  p_voucher_id uuid, p_company_id uuid, p_amount numeric, p_currency text, p_ref text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_v public.vouchers;
  v_months integer;
  v_own_invoice boolean;
  v_today date;
BEGIN
  SELECT * INTO v_v FROM public.vouchers
   WHERE id = p_voucher_id AND company_id = p_company_id FOR UPDATE;
  IF v_v.id IS NULL THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002'; END IF;
  IF v_v.status = 'active' AND v_v.stripe_payment_ref IS NOT DISTINCT FROM p_ref THEN
    RETURN jsonb_build_object('voucher', to_jsonb(v_v), 'changed', false);
  END IF;
  IF v_v.status <> 'pending_payment' THEN RAISE EXCEPTION 'not_pending' USING ERRCODE = 'P0001'; END IF;
  IF upper(coalesce(p_currency, '')) <> upper(v_v.currency) OR round(coalesce(p_amount, 0), 2) < v_v.amount THEN
    RAISE EXCEPTION 'amount_mismatch' USING ERRCODE = 'P0001';
  END IF;
  SELECT cs.voucher_validity_months, cs.payment_own_invoice INTO v_months, v_own_invoice
    FROM public.company_settings cs WHERE cs.id = v_v.company_id;
  v_today := (now() AT TIME ZONE public.company_tz(v_v.company_id))::date;
  UPDATE public.vouchers SET
    status = 'active', paid_at = now(), paid_method = 'card', paid_by = NULL, stripe_payment_ref = p_ref,
    issued_at = now(), expires_at = (v_today + make_interval(months => coalesce(v_months, 12)))::date,
    invoice_status = CASE WHEN vat_mode = 'single' AND NOT coalesce(v_own_invoice, false) THEN 'to_send' ELSE 'none' END
  WHERE id = v_v.id RETURNING * INTO v_v;
  RETURN jsonb_build_object('voucher', to_jsonb(v_v), 'changed', true);
END;
$$;
REVOKE ALL ON FUNCTION public.voucher_system_card_paid(uuid, uuid, numeric, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.voucher_system_card_paid(uuid, uuid, numeric, text, text) TO service_role;


DROP FUNCTION IF EXISTS public.get_guest_company_contacts(text, uuid);

COMMIT;
