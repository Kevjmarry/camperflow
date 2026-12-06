-- Migration 125: guest portal PR 6b: returning-guest (rebook) discount
--
-- 1. company_settings.rebook_discount_enabled / _percent / _months: each company decides whether
--    it offers a discount to guests who book again (off by default), how much (1-50 % of the
--    rental price, not fees or extras) and for how long after the trip (1-60 months, default 12).
--    Managers edit (existing company_settings RLS). Not granted to anon.
-- 2. bookings.rebook_code: a random code per finished booking, made when the guest first sees the
--    offer. It is NOT the guest's trip link, so the widget link can be shared without opening the
--    trip page. booking_requests.rebook_booking_id / discount_percent / discount_amount: the
--    discount a request was sent with (staff see it; the % stays as it was when sent).
-- 3. get_guest_rebook(code, token): main guest link only. The offer for a finished booking.
--    get_rebook_offer(company, code): for the widget. The % when the code belongs to that company,
--    the trip is finished, it is still valid and not used. apply_rebook_discount(request, token,
--    code, amount): right after a widget request is sent (with the request's own notify token);
--    attaches the discount. Each finished booking gives ONE discount: it counts as used while a
--    request with it is pending (not expired) or confirmed; declined / expired = usable again.
--    Everything also needs the online_booking add-on and booking requests switched on.
--
-- submit_booking_request is not changed. No service-role key.
-- Rollback: supabase/rollback/125_rollback.sql

BEGIN;

ALTER TABLE public.company_settings
  ADD COLUMN rebook_discount_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN rebook_discount_percent numeric(4,1) CHECK (rebook_discount_percent IS NULL OR rebook_discount_percent BETWEEN 1 AND 50),
  ADD COLUMN rebook_discount_months smallint NOT NULL DEFAULT 12 CHECK (rebook_discount_months BETWEEN 1 AND 60);

ALTER TABLE public.bookings ADD COLUMN rebook_code uuid;
CREATE UNIQUE INDEX bookings_rebook_code ON public.bookings (rebook_code) WHERE rebook_code IS NOT NULL;

ALTER TABLE public.booking_requests
  ADD COLUMN rebook_booking_id uuid REFERENCES public.bookings(id) ON DELETE SET NULL,
  ADD COLUMN discount_percent numeric(4,1) CHECK (discount_percent IS NULL OR discount_percent BETWEEN 1 AND 50),
  ADD COLUMN discount_amount numeric(10,2) CHECK (discount_amount IS NULL OR discount_amount >= 0);
CREATE INDEX booking_requests_rebook ON public.booking_requests (rebook_booking_id) WHERE rebook_booking_id IS NOT NULL;

-- The company's offer, when it is on and the company takes widget requests (internal).
CREATE FUNCTION public.rebook_settings(p_company uuid)
RETURNS TABLE (percent numeric, months int)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT s.rebook_discount_percent, s.rebook_discount_months::int
    FROM public.company_settings s
   WHERE s.id = p_company AND s.rebook_discount_enabled AND s.rebook_discount_percent IS NOT NULL
     AND coalesce(s.booking_requests_enabled, false) AND coalesce(s.widget_public_enabled, false)
     AND public.company_has_addon(p_company, 'online_booking')
$$;
REVOKE ALL ON FUNCTION public.rebook_settings(uuid) FROM PUBLIC, anon, authenticated;

-- Is the discount of this finished booking taken by a live request (other than p_except)?
CREATE FUNCTION public.rebook_used(p_booking uuid, p_except uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.booking_requests r
     WHERE r.rebook_booking_id = p_booking AND r.id IS DISTINCT FROM p_except
       AND (r.status = 'confirmed' OR (r.status = 'pending' AND r.expires_at > now())))
$$;
REVOKE ALL ON FUNCTION public.rebook_used(uuid, uuid) FROM PUBLIC, anon, authenticated;

-- ── The guest's offer (trip page) ────────────────────────────────────────────
CREATE FUNCTION public.get_guest_rebook(p_code text, p_token uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_b     record;
  v_s     record;
  v_until timestamptz;
  v_rcode uuid;
BEGIN
  SELECT b.id, b.company_id, b.status::text AS status, b.return_at, b.rebook_code INTO v_b
    FROM public.bookings b
   WHERE b.booking_number = p_code AND p_token IS NOT NULL AND b.guest_access_token = p_token;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  SELECT * INTO v_s FROM public.rebook_settings(v_b.company_id);
  IF v_s.percent IS NULL OR v_b.status <> 'completed' OR v_b.return_at IS NULL THEN
    RETURN jsonb_build_object('available', false);
  END IF;
  v_until := v_b.return_at + make_interval(months => v_s.months);
  IF now() > v_until THEN
    RETURN jsonb_build_object('available', false);
  END IF;
  v_rcode := v_b.rebook_code;
  IF v_rcode IS NULL THEN
    v_rcode := gen_random_uuid();
    UPDATE public.bookings SET rebook_code = v_rcode WHERE id = v_b.id;
  END IF;
  RETURN jsonb_build_object(
    'available', true,
    'company_id', v_b.company_id,
    'percent', v_s.percent,
    'valid_until', v_until,
    'used', public.rebook_used(v_b.id, NULL),
    'rebook_code', v_rcode);
END;
$$;
REVOKE ALL ON FUNCTION public.get_guest_rebook(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_guest_rebook(text, uuid) TO anon, authenticated;

-- ── The offer in the widget ──────────────────────────────────────────────────
CREATE FUNCTION public.get_rebook_offer(p_company_id uuid, p_rebook_code uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_b record;
  v_s record;
BEGIN
  IF p_company_id IS NULL OR p_rebook_code IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT b.id, b.status::text AS status, b.return_at INTO v_b
    FROM public.bookings b
   WHERE b.rebook_code = p_rebook_code AND b.company_id = p_company_id;
  IF NOT FOUND OR v_b.status <> 'completed' OR v_b.return_at IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT * INTO v_s FROM public.rebook_settings(p_company_id);
  IF v_s.percent IS NULL OR now() > v_b.return_at + make_interval(months => v_s.months)
     OR public.rebook_used(v_b.id, NULL) THEN
    RETURN NULL;
  END IF;
  RETURN jsonb_build_object('percent', v_s.percent, 'valid_until', v_b.return_at + make_interval(months => v_s.months));
END;
$$;
REVOKE ALL ON FUNCTION public.get_rebook_offer(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_rebook_offer(uuid, uuid) TO anon, authenticated;

-- ── Attach the discount to a request just sent from the widget ───────────────
CREATE FUNCTION public.apply_rebook_discount(p_request_id uuid, p_token uuid, p_rebook_code uuid, p_amount numeric)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_r record;
  v_b record;
  v_s record;
BEGIN
  IF p_request_id IS NULL OR p_token IS NULL OR p_rebook_code IS NULL
     OR p_amount IS NULL OR p_amount < 0 OR p_amount > 100000 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
  END IF;
  SELECT r.id, r.company_id, r.status, r.created_at, r.rebook_booking_id, r.estimated_total INTO v_r
    FROM public.booking_requests r
   WHERE r.id = p_request_id AND r.notify_token = p_token
   FOR UPDATE;
  IF NOT FOUND OR v_r.status <> 'pending' OR v_r.rebook_booking_id IS NOT NULL
     OR v_r.created_at < now() - interval '10 minutes' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  SELECT b.id, b.status::text AS status, b.return_at INTO v_b
    FROM public.bookings b
   WHERE b.rebook_code = p_rebook_code AND b.company_id = v_r.company_id;
  SELECT * INTO v_s FROM public.rebook_settings(v_r.company_id);
  IF v_b.id IS NULL OR v_b.status <> 'completed' OR v_b.return_at IS NULL OR v_s.percent IS NULL
     OR now() > v_b.return_at + make_interval(months => v_s.months) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_valid');
  END IF;
  -- One request at a time per finished booking, so the discount can't be taken twice.
  PERFORM pg_advisory_xact_lock(hashtext('rebook:' || v_b.id::text));
  IF public.rebook_used(v_b.id, v_r.id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'used');
  END IF;
  UPDATE public.booking_requests
     SET rebook_booking_id = v_b.id, discount_percent = v_s.percent,
         discount_amount = round(p_amount, 2) -- estimate only (0 when the company shows no prices); staff set the final price
   WHERE id = v_r.id;
  RETURN jsonb_build_object('ok', true, 'percent', v_s.percent);
END;
$$;
REVOKE ALL ON FUNCTION public.apply_rebook_discount(uuid, uuid, uuid, numeric) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.apply_rebook_discount(uuid, uuid, uuid, numeric) TO anon, authenticated;

COMMIT;
