-- Migration 110: guest portal PR 1 — trip timeline and Park4night card.
--
-- 1. company_settings.guest_park4night_enabled: the company recommends the Park4night app to its
--    guests (off by default). Not granted to anon (migration 091): guests get it from the
--    function below.
-- 2. get_guest_trip_status(code, token): the steps of the guest's trip timeline. Guests can't read
--    booking_renters, contracts or bookings.balance_invoice_sent directly, so this returns only
--    yes/no answers, and only with the booking's secret guest token (like get_guest_booking).
--    Every lookup is tied to the booking's own company.
--
-- The "bring yourself" packing list lives in guest_content_i18n (key bring_items): no change.
--
-- Rollback: supabase/rollback/110_rollback.sql

BEGIN;

ALTER TABLE public.company_settings
  ADD COLUMN guest_park4night_enabled boolean NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION public.get_guest_trip_status(p_code text, p_token uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'status',            b.status::text,
    'digital_contracts', public.company_has_addon(b.company_id, 'digital_contracts'),
    'checked_in',        EXISTS (
                           SELECT 1 FROM public.booking_renters r
                            WHERE r.booking_id = b.id AND r.company_id = b.company_id
                              AND (r.submitted_at IS NOT NULL OR r.verified_at IS NOT NULL)),
    'contract_signed',   EXISTS (
                           SELECT 1 FROM public.contracts c
                            WHERE c.booking_id = b.id AND c.company_id = b.company_id AND c.status = 'signed'),
    'invoice_sent',      coalesce(b.balance_invoice_sent, false),
    'park4night',        coalesce((SELECT s.guest_park4night_enabled FROM public.company_settings s WHERE s.id = b.company_id), false)
  )
  FROM public.bookings b
  WHERE b.booking_number = p_code
    AND p_token IS NOT NULL
    AND b.guest_access_token = p_token;
$$;

REVOKE ALL ON FUNCTION public.get_guest_trip_status(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_guest_trip_status(text, uuid) TO anon, authenticated;

COMMIT;
