-- Migration 216: guest contact details from the widget (Kevin 2026-12-23).
-- A. WhatsApp: the widget asks "I use WhatsApp on this number". The answer feeds the existing
--    WhatsApp rule (153): yes = staff see only "Send on WhatsApp", no = only "Copy message",
--    unknown (older requests, staff-made bookings) = both.
-- B. Names: first name and surname are kept separately on clients and requests, so guest e-mails
--    can greet "Dobrý deň, p. {surname}," (SK/CS) or with the full name (EN/DE/PL).
--    The old one-field names (customers.full_name, booking_requests.guest_name) stay and are kept in
--    step by triggers, so everything that reads them keeps working:
--      - first/last name written -> the full name is rebuilt from them;
--      - only the full name written -> it is split: last word = surname, the rest = first name.
--    Existing clients and requests are split the same way (a leading "[?]" / "?" marker is ignored).
--    One-word names get a first name only (e-mails then greet without a name).
--
-- 1. booking_requests.guest_whatsapp, guest_first_name, guest_last_name; customers.first_name, last_name.
-- 2. split_person_name(text): the one split rule (also used by the app, lib/customers/names.ts).
-- 3. Backfill (before the triggers exist, so the full names stay exactly as they are).
-- 4. Sync triggers on customers and booking_requests.
-- 5. set_booking_request_details(id, token, whatsapp, first, last): the widget route saves the
--    WhatsApp answer and the exact name parts right after submit_booking_request. Needs the request's
--    secret notify_token, only while the request is pending and at most 15 minutes old (like
--    claim_booking_request_notification, 097). No change to the big request functions.
-- 6. booking_requests_details_to_booking (AFTER UPDATE): when a request is confirmed into a booking,
--    the WhatsApp answer becomes the booking's WhatsApp setting (staff_metadata.whatsapp_optin)
--    unless staff already set one, and the booking's client gets the request's name parts when it
--    is the same name. Same company only.
BEGIN;

-- 0. Remove the earlier WhatsApp-only draft of 216 if it was ever run (no-op otherwise)
DROP TRIGGER IF EXISTS trg_booking_requests_whatsapp_to_booking ON public.booking_requests;
DROP FUNCTION IF EXISTS public.booking_requests_whatsapp_to_booking();
DROP FUNCTION IF EXISTS public.set_booking_request_whatsapp(uuid, uuid, boolean);

-- 1. Columns
ALTER TABLE public.booking_requests
  ADD COLUMN IF NOT EXISTS guest_whatsapp boolean,
  ADD COLUMN IF NOT EXISTS guest_first_name text CHECK (guest_first_name IS NULL OR char_length(guest_first_name) <= 200),
  ADD COLUMN IF NOT EXISTS guest_last_name text CHECK (guest_last_name IS NULL OR char_length(guest_last_name) <= 200);

ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS first_name text CHECK (first_name IS NULL OR char_length(first_name) <= 200),
  ADD COLUMN IF NOT EXISTS last_name text CHECK (last_name IS NULL OR char_length(last_name) <= 200);

-- 2. The split rule
CREATE OR REPLACE FUNCTION public.split_person_name(p_full text, OUT first_name text, OUT last_name text)
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  v_clean text := btrim(regexp_replace(coalesce(p_full, ''), '^\s*(\[\?\]|\?)\s*', ''));
  v_words text[];
BEGIN
  v_clean := regexp_replace(v_clean, '\s+', ' ', 'g');
  IF v_clean = '' THEN
    first_name := NULL; last_name := NULL; RETURN;
  END IF;
  v_words := string_to_array(v_clean, ' ');
  IF array_length(v_words, 1) = 1 THEN
    first_name := v_words[1]; last_name := NULL; RETURN;
  END IF;
  last_name := v_words[array_length(v_words, 1)];
  first_name := array_to_string(v_words[1:array_length(v_words, 1) - 1], ' ');
END;
$$;
REVOKE ALL ON FUNCTION public.split_person_name(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.split_person_name(text) TO authenticated;

-- 3. Backfill (no triggers on these columns yet)
UPDATE public.customers c
   SET first_name = s.first_name, last_name = s.last_name
  FROM (SELECT id, (public.split_person_name(full_name)).* FROM public.customers) s
 WHERE s.id = c.id AND c.first_name IS NULL AND c.last_name IS NULL AND c.full_name IS NOT NULL;

UPDATE public.booking_requests r
   SET guest_first_name = s.first_name, guest_last_name = s.last_name
  FROM (SELECT id, (public.split_person_name(guest_name)).* FROM public.booking_requests) s
 WHERE s.id = r.id AND r.guest_first_name IS NULL AND r.guest_last_name IS NULL;

-- 4. Sync triggers
CREATE OR REPLACE FUNCTION public.customers_sync_names()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_first text := nullif(btrim(coalesce(NEW.first_name, '')), '');
  v_last  text := nullif(btrim(coalesce(NEW.last_name, '')), '');
  v_split record;
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.first_name IS NOT DISTINCT FROM OLD.first_name AND NEW.last_name IS NOT DISTINCT FROM OLD.last_name
     AND NEW.full_name IS NOT DISTINCT FROM OLD.full_name THEN
    RETURN NEW;
  END IF;
  IF (TG_OP = 'INSERT' AND (v_first IS NOT NULL OR v_last IS NOT NULL))
     OR (TG_OP = 'UPDATE' AND (NEW.first_name IS DISTINCT FROM OLD.first_name OR NEW.last_name IS DISTINCT FROM OLD.last_name)) THEN
    NEW.first_name := v_first;
    NEW.last_name := v_last;
    IF v_first IS NOT NULL OR v_last IS NOT NULL THEN
      NEW.full_name := concat_ws(' ', v_first, v_last);
    END IF;
  ELSE
    v_split := public.split_person_name(NEW.full_name);
    NEW.first_name := v_split.first_name;
    NEW.last_name := v_split.last_name;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.customers_sync_names() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_customers_sync_names ON public.customers;
CREATE TRIGGER trg_customers_sync_names
  BEFORE INSERT OR UPDATE OF full_name, first_name, last_name ON public.customers
  FOR EACH ROW EXECUTE FUNCTION public.customers_sync_names();

CREATE OR REPLACE FUNCTION public.booking_requests_sync_names()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_first text := nullif(btrim(coalesce(NEW.guest_first_name, '')), '');
  v_last  text := nullif(btrim(coalesce(NEW.guest_last_name, '')), '');
  v_split record;
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.guest_first_name IS NOT DISTINCT FROM OLD.guest_first_name AND NEW.guest_last_name IS NOT DISTINCT FROM OLD.guest_last_name
     AND NEW.guest_name IS NOT DISTINCT FROM OLD.guest_name THEN
    RETURN NEW;
  END IF;
  IF (TG_OP = 'INSERT' AND (v_first IS NOT NULL OR v_last IS NOT NULL))
     OR (TG_OP = 'UPDATE' AND (NEW.guest_first_name IS DISTINCT FROM OLD.guest_first_name OR NEW.guest_last_name IS DISTINCT FROM OLD.guest_last_name)) THEN
    NEW.guest_first_name := v_first;
    NEW.guest_last_name := v_last;
    IF v_first IS NOT NULL OR v_last IS NOT NULL THEN
      NEW.guest_name := concat_ws(' ', v_first, v_last);
    END IF;
  ELSE
    v_split := public.split_person_name(NEW.guest_name);
    NEW.guest_first_name := v_split.first_name;
    NEW.guest_last_name := v_split.last_name;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.booking_requests_sync_names() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_booking_requests_sync_names ON public.booking_requests;
CREATE TRIGGER trg_booking_requests_sync_names
  BEFORE INSERT OR UPDATE OF guest_name, guest_first_name, guest_last_name ON public.booking_requests
  FOR EACH ROW EXECUTE FUNCTION public.booking_requests_sync_names();

-- 5. The widget saves the WhatsApp answer and the exact name parts
CREATE OR REPLACE FUNCTION public.set_booking_request_details(
  p_request_id uuid, p_token uuid, p_whatsapp boolean, p_first_name text, p_last_name text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_first text := nullif(btrim(coalesce(p_first_name, '')), '');
  v_last  text := nullif(btrim(coalesce(p_last_name, '')), '');
  v_rows integer;
BEGIN
  IF p_request_id IS NULL OR p_token IS NULL
     OR char_length(coalesce(v_first, '')) > 200 OR char_length(coalesce(v_last, '')) > 200 THEN
    RETURN false;
  END IF;
  UPDATE public.booking_requests r
     SET guest_whatsapp = coalesce(p_whatsapp, r.guest_whatsapp),
         guest_first_name = CASE WHEN v_first IS NOT NULL AND v_last IS NOT NULL THEN v_first ELSE r.guest_first_name END,
         guest_last_name  = CASE WHEN v_first IS NOT NULL AND v_last IS NOT NULL THEN v_last  ELSE r.guest_last_name END
   WHERE r.id = p_request_id
     AND r.notify_token = p_token
     AND r.status = 'pending'
     AND r.created_at > now() - interval '15 minutes';
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows = 1;
END;
$$;
REVOKE ALL ON FUNCTION public.set_booking_request_details(uuid, uuid, boolean, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.set_booking_request_details(uuid, uuid, boolean, text, text) TO anon, authenticated;

-- 6. On confirm: WhatsApp answer to the booking, name parts to its client
CREATE OR REPLACE FUNCTION public.booking_requests_details_to_booking()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_customer uuid;
BEGIN
  IF NEW.booking_id IS NULL
     OR NOT (OLD.booking_id IS DISTINCT FROM NEW.booking_id OR OLD.status IS DISTINCT FROM NEW.status) THEN
    RETURN NEW;
  END IF;
  IF NEW.guest_whatsapp IS NOT NULL THEN
    UPDATE public.bookings b
       SET staff_metadata = coalesce(b.staff_metadata, '{}'::jsonb) || jsonb_build_object('whatsapp_optin', NEW.guest_whatsapp)
     WHERE b.id = NEW.booking_id
       AND b.company_id = NEW.company_id
       AND NOT (coalesce(b.staff_metadata, '{}'::jsonb) ? 'whatsapp_optin');
  END IF;
  IF NEW.guest_first_name IS NOT NULL AND NEW.guest_last_name IS NOT NULL THEN
    SELECT b.customer_id INTO v_customer FROM public.bookings b
     WHERE b.id = NEW.booking_id AND b.company_id = NEW.company_id;
    IF v_customer IS NOT NULL THEN
      UPDATE public.customers c
         SET first_name = NEW.guest_first_name, last_name = NEW.guest_last_name
       WHERE c.id = v_customer
         AND c.company_id = NEW.company_id
         AND lower(btrim(coalesce(c.full_name, ''))) = lower(btrim(NEW.guest_name))
         AND (c.first_name IS DISTINCT FROM NEW.guest_first_name OR c.last_name IS DISTINCT FROM NEW.guest_last_name);
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.booking_requests_details_to_booking() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_booking_requests_details_to_booking ON public.booking_requests;
CREATE TRIGGER trg_booking_requests_details_to_booking
  AFTER UPDATE OF status, booking_id ON public.booking_requests
  FOR EACH ROW EXECUTE FUNCTION public.booking_requests_details_to_booking();

COMMIT;
