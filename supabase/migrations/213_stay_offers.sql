-- Migration 213: personal short-stay links ("stay offers").
-- Staff send one guest a secret link to request one van for set dates below the minimum stay,
-- at the normal price or a price per night/day they set (unit_price; NULL = normal prices).
-- One use: the first request through the link closes it. Expires after 7 days by default.
-- 1. stay_offers: company-scoped; staff read, managers create/change/delete (RLS + company_id).
-- 2. get_stay_offer(company, token): what the widget needs (van id and name, dates, price), only while the link
--    is open and the company has the Online booking add-on. Token-only, like get_rebook_offer.
-- 3. use_stay_offer(request, request token, link token): marks the link used by a request just sent
--    through the widget (same van and dates, same company; request at most 10 minutes old).
BEGIN;

CREATE TABLE public.stay_offers (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id   uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  vehicle_id   uuid NOT NULL REFERENCES public.vehicles(id) ON DELETE CASCADE,
  pickup_date  date NOT NULL,
  return_date  date NOT NULL,
  unit_price   numeric(10,2),
  guest_name   text,
  token        uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  expires_at   timestamptz NOT NULL DEFAULT (now() + interval '7 days'),
  cancelled_at timestamptz,
  used_at      timestamptz,
  request_id   uuid REFERENCES public.booking_requests(id) ON DELETE SET NULL,
  created_by   uuid DEFAULT auth.uid(),
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT stay_offers_dates CHECK (return_date > pickup_date AND return_date <= pickup_date + 366),
  CONSTRAINT stay_offers_price CHECK (unit_price IS NULL OR (unit_price >= 0 AND unit_price <= 100000)),
  CONSTRAINT stay_offers_name CHECK (guest_name IS NULL OR char_length(guest_name) <= 120),
  CONSTRAINT stay_offers_expiry CHECK (expires_at <= created_at + interval '90 days')
);
CREATE INDEX stay_offers_company_idx ON public.stay_offers (company_id, created_at DESC);
CREATE INDEX stay_offers_vehicle_idx ON public.stay_offers (vehicle_id);
CREATE INDEX stay_offers_request_idx ON public.stay_offers (request_id);

-- The van must be one of the company's own.
CREATE OR REPLACE FUNCTION public.stay_offers_check_vehicle()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.vehicles v WHERE v.id = NEW.vehicle_id AND v.company_id = NEW.company_id) THEN
    RAISE EXCEPTION 'stay_offers: the vehicle must belong to the same company' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.stay_offers_check_vehicle() FROM PUBLIC, anon;
CREATE TRIGGER stay_offers_check_vehicle
  BEFORE INSERT OR UPDATE OF vehicle_id, company_id ON public.stay_offers
  FOR EACH ROW EXECUTE FUNCTION public.stay_offers_check_vehicle();

ALTER TABLE public.stay_offers ENABLE ROW LEVEL SECURITY;
CREATE POLICY stay_offers_staff_select ON public.stay_offers
  FOR SELECT TO authenticated
  USING (company_id = (SELECT public.current_staff_company_id()));
CREATE POLICY stay_offers_manager_insert ON public.stay_offers
  FOR INSERT TO authenticated
  WITH CHECK (company_id = (SELECT public.current_staff_company_id()) AND (SELECT public.current_staff_can_manage()));
CREATE POLICY stay_offers_manager_update ON public.stay_offers
  FOR UPDATE TO authenticated
  USING      (company_id = (SELECT public.current_staff_company_id()) AND (SELECT public.current_staff_can_manage()))
  WITH CHECK (company_id = (SELECT public.current_staff_company_id()) AND (SELECT public.current_staff_can_manage()));
CREATE POLICY stay_offers_manager_delete ON public.stay_offers
  FOR DELETE TO authenticated
  USING (company_id = (SELECT public.current_staff_company_id()) AND (SELECT public.current_staff_can_manage()));
REVOKE ALL ON public.stay_offers FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.stay_offers TO authenticated;

-- Widget: an open link's van, dates and price. NULL when the link is unknown, used, cancelled,
-- expired, for another company, or the company has no Online booking add-on.
CREATE OR REPLACE FUNCTION public.get_stay_offer(p_company_id uuid, p_token uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object('vehicle_id', o.vehicle_id, 'vehicle_name', v.name, 'pickup_date', o.pickup_date,
                            'return_date', o.return_date, 'unit_price', o.unit_price)
    FROM public.stay_offers o
    JOIN public.vehicles v ON v.id = o.vehicle_id AND v.company_id = o.company_id
   WHERE o.company_id = p_company_id AND o.token = p_token
     AND o.used_at IS NULL AND o.cancelled_at IS NULL AND o.expires_at > now()
     AND v.lifecycle_status = 'active'
     AND public.company_has_addon(o.company_id, 'online_booking');
$$;
REVOKE ALL ON FUNCTION public.get_stay_offer(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_stay_offer(uuid, uuid) TO anon, authenticated;

-- Widget: closes the link for the request just sent through it.
CREATE OR REPLACE FUNCTION public.use_stay_offer(p_request_id uuid, p_token uuid, p_stay_token uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_r record;
  v_o record;
BEGIN
  IF p_request_id IS NULL OR p_token IS NULL OR p_stay_token IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
  END IF;
  SELECT r.id, r.company_id, r.status, r.created_at, r.vehicle_id, r.pickup_date, r.return_date INTO v_r
    FROM public.booking_requests r
   WHERE r.id = p_request_id AND r.notify_token = p_token;
  IF NOT FOUND OR v_r.status <> 'pending' OR v_r.created_at < now() - interval '10 minutes' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  SELECT o.id INTO v_o
    FROM public.stay_offers o
   WHERE o.token = p_stay_token AND o.company_id = v_r.company_id
     AND o.vehicle_id = v_r.vehicle_id AND o.pickup_date = v_r.pickup_date AND o.return_date = v_r.return_date
     AND o.used_at IS NULL AND o.cancelled_at IS NULL AND o.expires_at > now()
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_valid');
  END IF;
  UPDATE public.stay_offers SET used_at = now(), request_id = v_r.id WHERE id = v_o.id;
  RETURN jsonb_build_object('ok', true);
END;
$$;
REVOKE ALL ON FUNCTION public.use_stay_offer(uuid, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.use_stay_offer(uuid, uuid, uuid) TO anon, authenticated;

COMMIT;
