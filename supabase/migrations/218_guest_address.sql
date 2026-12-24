-- Migration 218: the guest's address with the booking request (Kevin 2026-12-23)
--
-- The booking form asks every guest for an address (a company booking: the company's registered
-- address, filled in from its IČO). It is needed early: a VAT payer issues the tax document for a
-- deposit within 15 days, usually before the guest's online check-in.
--
-- 1. booking_requests.guest_street / guest_postal_code / guest_city / guest_country.
-- 2. customers.street / postal_code / city / country: the client's address on their profile.
-- 3. set_booking_request_address(request, token, street, postal code, city, country): the widget API
--    saves the address right after sending the request. Same rules as 216: the request's secret
--    token, still pending, and within 15 minutes of sending. anon + authenticated.
-- 4. On confirm (AFTER trigger): a private guest's address goes to the booking's renter details
--    (a new row only: never overwrites details that exist; company bookings get their renter row
--    from the confirm route, which adds the address), and to the client when the client has no
--    address yet.
--
-- Rollback: supabase/rollback/218_guest_address_rollback.sql

BEGIN;

-- ── 1 + 2. Columns ───────────────────────────────────────────────────────────
ALTER TABLE public.booking_requests
  ADD COLUMN IF NOT EXISTS guest_street      text CHECK (guest_street IS NULL OR char_length(guest_street) <= 200),
  ADD COLUMN IF NOT EXISTS guest_postal_code text CHECK (guest_postal_code IS NULL OR char_length(guest_postal_code) <= 20),
  ADD COLUMN IF NOT EXISTS guest_city        text CHECK (guest_city IS NULL OR char_length(guest_city) <= 100),
  ADD COLUMN IF NOT EXISTS guest_country     text CHECK (guest_country IS NULL OR char_length(guest_country) <= 100);

ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS street      text CHECK (street IS NULL OR char_length(street) <= 200),
  ADD COLUMN IF NOT EXISTS postal_code text CHECK (postal_code IS NULL OR char_length(postal_code) <= 20),
  ADD COLUMN IF NOT EXISTS city        text CHECK (city IS NULL OR char_length(city) <= 100),
  ADD COLUMN IF NOT EXISTS country     text CHECK (country IS NULL OR char_length(country) <= 100);

-- ── 3. Save the address with the request's token ─────────────────────────────
CREATE OR REPLACE FUNCTION public.set_booking_request_address(
  p_request_id uuid, p_token uuid, p_street text, p_postal_code text, p_city text, p_country text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_street  text := nullif(btrim(coalesce(p_street, '')), '');
  v_postal  text := nullif(btrim(coalesce(p_postal_code, '')), '');
  v_city    text := nullif(btrim(coalesce(p_city, '')), '');
  v_country text := nullif(btrim(coalesce(p_country, '')), '');
  v_rows integer;
BEGIN
  IF p_request_id IS NULL OR p_token IS NULL OR v_street IS NULL OR v_city IS NULL
     OR char_length(v_street) > 200 OR char_length(coalesce(v_postal, '')) > 20
     OR char_length(v_city) > 100 OR char_length(coalesce(v_country, '')) > 100 THEN
    RETURN false;
  END IF;
  UPDATE public.booking_requests r
     SET guest_street = v_street, guest_postal_code = v_postal, guest_city = v_city, guest_country = v_country
   WHERE r.id = p_request_id
     AND r.notify_token = p_token
     AND r.status = 'pending'
     AND r.created_at > now() - interval '15 minutes';
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows = 1;
END;
$$;
REVOKE ALL ON FUNCTION public.set_booking_request_address(uuid, uuid, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.set_booking_request_address(uuid, uuid, text, text, text, text) TO anon, authenticated;

-- ── 4. On confirm: to the renter details and the client ─────────────────────
CREATE OR REPLACE FUNCTION public.booking_requests_address_to_booking()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_customer uuid;
BEGIN
  IF NEW.booking_id IS NULL OR NEW.guest_street IS NULL OR NEW.guest_city IS NULL
     OR NOT (OLD.booking_id IS DISTINCT FROM NEW.booking_id OR OLD.status IS DISTINCT FROM NEW.status) THEN
    RETURN NEW;
  END IF;
  -- Private guests only; a company booking's renter row comes from the confirm route (188).
  IF NEW.guest_company IS NULL THEN
    INSERT INTO public.booking_renters (booking_id, company_id, renter_type, full_name, street, postal_code, city, country, phone, email)
    SELECT NEW.booking_id, NEW.company_id, 'individual', left(nullif(btrim(coalesce(NEW.guest_name, '')), ''), 200),
           NEW.guest_street, NEW.guest_postal_code, NEW.guest_city, NEW.guest_country,
           left(nullif(btrim(coalesce(NEW.guest_phone, '')), ''), 50),
           CASE WHEN lower(btrim(coalesce(NEW.guest_email, ''))) ~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' THEN lower(btrim(NEW.guest_email)) END
      FROM public.bookings b
     WHERE b.id = NEW.booking_id AND b.company_id = NEW.company_id
    ON CONFLICT (booking_id) DO NOTHING;
  END IF;
  SELECT b.customer_id INTO v_customer FROM public.bookings b
   WHERE b.id = NEW.booking_id AND b.company_id = NEW.company_id;
  IF v_customer IS NOT NULL THEN
    UPDATE public.customers c
       SET street = NEW.guest_street, postal_code = NEW.guest_postal_code, city = NEW.guest_city, country = NEW.guest_country
     WHERE c.id = v_customer
       AND c.company_id = NEW.company_id
       AND c.street IS NULL AND c.city IS NULL;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.booking_requests_address_to_booking() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_booking_requests_address_to_booking ON public.booking_requests;
CREATE TRIGGER trg_booking_requests_address_to_booking
  AFTER UPDATE OF booking_id, status ON public.booking_requests
  FOR EACH ROW EXECUTE FUNCTION public.booking_requests_address_to_booking();

COMMIT;
