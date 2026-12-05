-- Rollback for migration 121 (guest portal PR 3: add-ons before pickup).
-- 121 only adds objects (no existing function is replaced), so the rollback drops them.
-- Guest add-on requests are lost; extras already approved stay on the bookings (booking_extras).

BEGIN;

DROP FUNCTION IF EXISTS public.decide_addon_request(uuid, text, text);
DROP FUNCTION IF EXISTS public.guest_cancel_addon_request(text, uuid);
DROP FUNCTION IF EXISTS public.guest_request_addons(text, uuid, jsonb, uuid, numeric, text);
DROP FUNCTION IF EXISTS public.get_guest_addon_options(text, uuid);
DROP TABLE IF EXISTS public.booking_addon_requests;
ALTER TABLE public.company_settings DROP COLUMN IF EXISTS guest_addons_enabled;

COMMIT;
