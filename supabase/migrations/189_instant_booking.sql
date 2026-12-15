-- 189: Instant booking with a deposit (approved by Kevin 2026-12-15).
--
-- Per company (Company → Payments): instead of "Request booking", the widget shows "Book now" for
-- all vans or chosen vans. The guest pays a deposit (percent, fixed amount or 100%) by Stripe
-- Checkout on the company's OWN connected Stripe account (162) and the booking is confirmed at
-- once. No "request instead" for those vans; bookings sooner than N days ahead stay requests.
-- Refunds when the company cancels: by hand in the company's Stripe dashboard.
--
--   * company_settings.instant_*: the switch, the vans (NULL = all), the deposit rule, N days.
--   * get_widget_instant(company): what the widget needs, only when instant booking can work
--     (switch on, requests on, guest payments + card on, Stripe account active, Online booking).
--   * start_instant_request(id, token, total, amount): the widget API marks its own new request
--     (secret token, first 10 minutes only) as instant and shortens its date hold to 30 minutes
--     (the Stripe Checkout lifetime). total/amount are for display only.
--   * confirm_instant_request(...): called ONLY by the Stripe Connect webhook (service role, as
--     approved for 162) when the deposit is paid. The total and the amount come from the Checkout
--     session that the server created, never from the guest's browser. It creates the booking as
--     Approve does (confirm_booking_request, 156: client record, times, number), sets the agreed
--     price to that total and records the deposit as a paid card payment. If the booking can't be
--     made (dates taken meanwhile, request no longer pending, blocked client, wrong currency), the
--     payment is kept on the request with instant_issue so staff refund it in Stripe.
-- No new service-role use beyond the existing Connect webhook. Rollback: supabase/rollback/189_rollback.sql

BEGIN;

-- ── 1. Settings ──────────────────────────────────────────────────────────────
ALTER TABLE public.company_settings
  ADD COLUMN IF NOT EXISTS instant_booking_enabled     boolean       NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS instant_booking_vehicle_ids uuid[],
  ADD COLUMN IF NOT EXISTS instant_deposit_type        text          NOT NULL DEFAULT 'percent',
  ADD COLUMN IF NOT EXISTS instant_deposit_value       numeric(10,2) NOT NULL DEFAULT 30,
  ADD COLUMN IF NOT EXISTS instant_min_days            smallint      NOT NULL DEFAULT 0;
ALTER TABLE public.company_settings DROP CONSTRAINT IF EXISTS company_settings_instant_deposit_check;
ALTER TABLE public.company_settings ADD CONSTRAINT company_settings_instant_deposit_check CHECK (
  instant_deposit_type IN ('percent', 'fixed', 'full')
  AND instant_deposit_value > 0 AND instant_deposit_value <= 1000000
  AND (instant_deposit_type <> 'percent' OR instant_deposit_value <= 100)
  AND instant_min_days BETWEEN 0 AND 365
  AND (instant_booking_vehicle_ids IS NULL OR cardinality(instant_booking_vehicle_ids) <= 200));
COMMENT ON COLUMN public.company_settings.instant_booking_enabled IS '189: widget "Book now" with a deposit paid by card (Stripe Connect).';
COMMENT ON COLUMN public.company_settings.instant_booking_vehicle_ids IS '189: vans with instant booking; NULL = all vans.';

-- ── 2. Requests ──────────────────────────────────────────────────────────────
ALTER TABLE public.booking_requests
  ADD COLUMN IF NOT EXISTS instant             boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS instant_total       numeric(12,2) CHECK (instant_total IS NULL OR instant_total >= 0),
  ADD COLUMN IF NOT EXISTS instant_amount      numeric(12,2) CHECK (instant_amount IS NULL OR instant_amount >= 0),
  ADD COLUMN IF NOT EXISTS instant_paid_at     timestamptz,
  ADD COLUMN IF NOT EXISTS instant_payment_ref text CHECK (instant_payment_ref IS NULL OR char_length(instant_payment_ref) <= 255),
  ADD COLUMN IF NOT EXISTS instant_issue       text CHECK (instant_issue IS NULL OR instant_issue IN ('dates_taken', 'not_pending', 'blocked_client', 'currency'));
COMMENT ON COLUMN public.booking_requests.instant IS '189: started as instant booking (guest sent to pay the deposit; 30-minute hold).';
COMMENT ON COLUMN public.booking_requests.instant_issue IS '189: deposit paid but no booking made; staff refund it in Stripe.';

-- ── 3. What the widget needs ─────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.get_widget_instant(p_company_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'vehicle_ids',   cs.instant_booking_vehicle_ids,
    'deposit_type',  cs.instant_deposit_type,
    'deposit_value', cs.instant_deposit_value,
    'min_days',      cs.instant_min_days,
    'currency',      coalesce(cs.booking_currency, 'EUR'),
    'today',         (now() AT TIME ZONE public.company_tz(cs.id))::date)
  FROM public.company_settings cs
  JOIN public.companies c ON c.id = cs.id
  WHERE cs.id = p_company_id
    AND cs.instant_booking_enabled AND cs.booking_requests_enabled
    AND cs.payments_enabled AND cs.payment_card_enabled
    AND c.stripe_connect_status = 'active' AND c.stripe_connect_account_id IS NOT NULL
    AND public.company_has_addon(cs.id, 'online_booking')
$$;
REVOKE ALL ON FUNCTION public.get_widget_instant(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_widget_instant(uuid) TO anon, authenticated;

-- ── 4. The widget API marks its new request as instant ───────────────────────
CREATE OR REPLACE FUNCTION public.start_instant_request(p_request_id uuid, p_token uuid, p_total numeric, p_amount numeric)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_req  public.booking_requests%ROWTYPE;
  v_cfg  jsonb;
  v_ids  jsonb;
  v_acct text;
  v_name text;
BEGIN
  IF p_request_id IS NULL OR p_token IS NULL OR p_total IS NULL OR p_amount IS NULL
     OR p_total <= 0 OR p_amount <= 0 OR p_amount > p_total OR p_total > 99999999 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
  END IF;
  SELECT * INTO v_req FROM public.booking_requests
   WHERE id = p_request_id AND notify_token = p_token FOR UPDATE;
  IF NOT FOUND OR v_req.status <> 'pending' OR v_req.instant
     OR v_req.created_at < now() - interval '10 minutes' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  v_cfg := public.get_widget_instant(v_req.company_id);
  IF v_cfg IS NULL THEN RETURN jsonb_build_object('ok', false, 'error', 'not_instant'); END IF;
  v_ids := v_cfg -> 'vehicle_ids';
  IF v_ids IS NOT NULL AND jsonb_typeof(v_ids) = 'array' AND NOT (v_ids ? v_req.vehicle_id::text) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_instant');
  END IF;
  IF v_req.pickup_date < (v_cfg ->> 'today')::date + (v_cfg ->> 'min_days')::int THEN
    RETURN jsonb_build_object('ok', false, 'error', 'too_soon');
  END IF;

  UPDATE public.booking_requests
     SET instant = true, instant_total = round(p_total, 2), instant_amount = round(p_amount, 2),
         expires_at = least(expires_at, now() + interval '30 minutes'), updated_at = now()
   WHERE id = v_req.id;

  SELECT c.stripe_connect_account_id, coalesce(nullif(cs.name, ''), c.name) INTO v_acct, v_name
    FROM public.companies c JOIN public.company_settings cs ON cs.id = c.id WHERE c.id = v_req.company_id;
  RETURN jsonb_build_object('ok', true, 'account', v_acct, 'company', v_name,
    'currency', v_cfg ->> 'currency', 'email', v_req.guest_email, 'locale', v_req.locale,
    'expires_at', least(v_req.expires_at, now() + interval '30 minutes'));
END;
$$;
REVOKE ALL ON FUNCTION public.start_instant_request(uuid, uuid, numeric, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.start_instant_request(uuid, uuid, numeric, numeric) TO anon, authenticated;

-- ── 5. Deposit paid (Stripe Connect webhook only): make the booking ───────────
CREATE OR REPLACE FUNCTION public.confirm_instant_request(
  p_request_id uuid, p_company_id uuid, p_total numeric, p_paid numeric, p_currency text, p_ref text
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_req       public.booking_requests%ROWTYPE;
  v_settings  record;
  v_tz        text;
  v_pickup_at timestamptz;
  v_return_at timestamptz;
  v_number    text;
  v_booking   uuid;
  v_customer  uuid;
  v_c_email   text;
  v_c_name    text;
  v_c_phone   text;
  v_year      integer;
  v_no        integer;
  v_pay       public.booking_payments;
BEGIN
  IF p_request_id IS NULL OR p_company_id IS NULL OR p_ref IS NULL OR btrim(p_ref) = ''
     OR p_total IS NULL OR p_paid IS NULL OR p_total <= 0 OR p_paid <= 0 OR p_total > 99999999 THEN
    RAISE EXCEPTION 'invalid_input' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_req FROM public.booking_requests
   WHERE id = p_request_id AND company_id = p_company_id AND instant FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002'; END IF;

  -- The same payment again (Stripe retries): answer as the first time.
  IF v_req.instant_payment_ref = left(p_ref, 255) THEN
    RETURN jsonb_build_object('ok', v_req.booking_id IS NOT NULL, 'repeat', true, 'booking_id', v_req.booking_id,
      'error', v_req.instant_issue);
  END IF;
  -- From here on the money is in: keep it on the request whatever happens.
  UPDATE public.booking_requests SET instant_paid_at = now(), instant_payment_ref = left(p_ref, 255),
         instant_total = round(p_total, 2), instant_amount = round(p_paid, 2), updated_at = now()
   WHERE id = v_req.id;

  IF v_req.status <> 'pending' THEN
    UPDATE public.booking_requests SET instant_issue = 'not_pending' WHERE id = v_req.id;
    RETURN jsonb_build_object('ok', false, 'error', 'not_pending');
  END IF;

  SELECT cs.company_timezone, cs.pickup_time, cs.dropoff_time, coalesce(cs.booking_currency, 'EUR') AS currency, cs.payment_own_invoice
    INTO v_settings FROM public.company_settings cs WHERE cs.id = v_req.company_id;
  IF upper(coalesce(p_currency, '')) <> upper(v_settings.currency) THEN
    UPDATE public.booking_requests SET instant_issue = 'currency' WHERE id = v_req.id;
    RETURN jsonb_build_object('ok', false, 'error', 'currency');
  END IF;
  v_tz := coalesce(nullif(v_settings.company_timezone, ''), 'UTC');
  BEGIN
    PERFORM now() AT TIME ZONE v_tz;
  EXCEPTION WHEN others THEN
    v_tz := 'UTC';
  END;

  -- Still free? (The hold may have run out while the guest paid.)
  IF EXISTS (
    SELECT 1 FROM public.bookings b
     WHERE b.company_id = v_req.company_id AND b.vehicle_id = v_req.vehicle_id
       AND b.status <> 'cancelled'
       AND daterange((b.pickup_at AT TIME ZONE v_tz)::date,
                     greatest((b.return_at AT TIME ZONE v_tz)::date, (b.pickup_at AT TIME ZONE v_tz)::date + 1), '[)')
           && daterange(v_req.pickup_date, v_req.return_date, '[)')
  ) THEN
    UPDATE public.booking_requests SET instant_issue = 'dates_taken' WHERE id = v_req.id;
    RETURN jsonb_build_object('ok', false, 'error', 'dates_taken');
  END IF;

  v_pickup_at := (v_req.pickup_date + coalesce(v_settings.pickup_time::time, time '15:00')) AT TIME ZONE v_tz;
  v_return_at := (v_req.return_date + coalesce(v_settings.dropoff_time::time, time '10:00')) AT TIME ZONE v_tz;
  IF v_return_at <= v_pickup_at THEN v_return_at := v_pickup_at + interval '1 hour'; END IF;
  v_number := 'BK-' || to_char(now() AT TIME ZONE v_tz, 'YYYYMMDD') || '-'
              || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 4));

  -- The guest's client record, as Approve does (156).
  v_c_email := nullif(lower(btrim(coalesce(v_req.guest_email, ''))), '');
  v_c_name  := nullif(btrim(coalesce(v_req.guest_name, '')), '');
  v_c_phone := nullif(btrim(coalesce(v_req.guest_phone, '')), '');
  IF v_c_email IS NOT NULL THEN
    SELECT c.id INTO v_customer FROM public.customers c
     WHERE c.company_id = v_req.company_id AND lower(btrim(c.email)) = v_c_email ORDER BY c.created_at LIMIT 1;
  END IF;
  IF v_customer IS NULL AND v_c_name IS NOT NULL AND v_c_phone IS NOT NULL THEN
    SELECT c.id INTO v_customer FROM public.customers c
     WHERE c.company_id = v_req.company_id AND c.full_name = v_c_name AND c.phone = v_c_phone ORDER BY c.created_at LIMIT 1;
  END IF;
  IF v_customer IS NULL AND (v_c_email IS NOT NULL OR v_c_phone IS NOT NULL) THEN
    BEGIN
      INSERT INTO public.customers (company_id, full_name, email, phone)
      VALUES (v_req.company_id, v_c_name, v_c_email, v_c_phone) RETURNING id INTO v_customer;
    EXCEPTION WHEN others THEN
      v_customer := NULL;
    END;
  END IF;

  BEGIN
    INSERT INTO public.bookings (
      company_id, booking_number, status, pickup_at, return_at, vehicle_id,
      customer_name, customer_phone, customer_email, notes, staff_metadata, customer_id, agreed_price
    ) VALUES (
      v_req.company_id, v_number, 'confirmed', v_pickup_at, v_return_at, v_req.vehicle_id,
      v_req.guest_name, coalesce(v_req.guest_phone, ''), v_req.guest_email, v_req.message,
      jsonb_build_object('booking_request', jsonb_build_object(
        'request_id', v_req.id, 'extras', v_req.extras, 'package_id', v_req.package_id,
        'estimated_total', v_req.estimated_total, 'final_price', round(p_total, 2),
        'currency', v_req.currency, 'locale', v_req.locale, 'instant', true)),
      v_customer, round(p_total, 2)
    ) RETURNING id INTO v_booking;
  EXCEPTION WHEN others THEN
    IF SQLERRM LIKE '%blocked_client%' THEN
      UPDATE public.booking_requests SET instant_issue = 'blocked_client' WHERE id = v_req.id;
      RETURN jsonb_build_object('ok', false, 'error', 'blocked_client');
    END IF;
    RAISE;
  END;

  -- A friends & family client (179) is made a special arrangement at 0 on insert; a guest who paid
  -- online booked at the normal price, so it stays a normal booking (no user here: allowed, 185).
  UPDATE public.bookings SET free_stay = false, free_stay_deposit = false, agreed_price = round(p_total, 2)
   WHERE id = v_booking AND free_stay;

  UPDATE public.booking_requests
     SET status = 'confirmed', final_price = round(p_total, 2), decided_at = now(), decided_by = NULL,
         booking_id = v_booking, instant_issue = NULL, updated_at = now()
   WHERE id = v_req.id;

  -- The deposit, already paid by card (numbered like payment_system_create, 162).
  v_year := extract(year FROM (now() AT TIME ZONE v_tz))::integer;
  INSERT INTO public.payment_number_counters AS pc (company_id, year, last_no)
  VALUES (v_req.company_id, v_year, 1)
  ON CONFLICT (company_id, year) DO UPDATE SET last_no = pc.last_no + 1
  RETURNING last_no INTO v_no;
  INSERT INTO public.booking_payments (company_id, booking_id, number, kind, method, amount, currency,
                                       status, paid_amount, paid_at, stripe_payment_ref, invoice_status, note)
  VALUES (v_req.company_id, v_booking, 'PF-' || v_year || '-' || lpad(v_no::text, 4, '0'),
          CASE WHEN p_paid >= p_total THEN 'full' ELSE 'first' END, 'card', round(p_paid, 2), v_settings.currency,
          'paid', round(p_paid, 2), now(), left(p_ref, 255),
          CASE WHEN coalesce(v_settings.payment_own_invoice, false) THEN 'none' ELSE 'to_send' END,
          'Instant booking: paid online')
  RETURNING * INTO v_pay;
  PERFORM public.push_enqueue(v_req.company_id, 'payment_received', 'payment_received:' || v_pay.id || ':' || v_pay.paid_amount,
    jsonb_build_object('payment_id', v_pay.id, 'booking_id', v_booking, 'booking_number', v_number,
                       'number', v_pay.number, 'amount', v_pay.paid_amount, 'currency', v_pay.currency, 'kind', v_pay.kind,
                       'method', 'card', 'path', '/staff/bookings/' || v_booking));

  RETURN jsonb_build_object('ok', true, 'booking_id', v_booking, 'booking_number', v_number, 'payment_id', v_pay.id);
END;
$$;
REVOKE ALL ON FUNCTION public.confirm_instant_request(uuid, uuid, numeric, numeric, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_instant_request(uuid, uuid, numeric, numeric, text, text) TO service_role;

COMMIT;
