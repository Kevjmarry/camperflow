-- Migration 086: guest booking lookup requires the link's secret token (step 1 of 2)
--
-- Problem (found 2026-12-03): get_guest_booking_by_code(p_code) returns a booking's
-- customer name, email, phone and staff_metadata to anyone (anon) who knows the booking
-- number. Booking numbers follow BK-YYYYMMDD-XXXX and can be guessed. Every guest link
-- and QR code already carries bookings.guest_access_token (NOT NULL, migration 056),
-- but nothing checked it.
--
-- Step 1 (this migration, ADD ONLY, nothing breaks): new function
-- get_guest_booking(p_code, p_token) that returns the same columns as the old one but
-- only when the token matches. The app switches to it in the same PR.
-- Step 2 (migration 087, applied after the app is live): drop the old number-only
-- get_guest_booking_by_code and lock get_guest_checklists_by_code.
--
-- Rollback: supabase/rollback/086_rollback.sql

BEGIN;

CREATE OR REPLACE FUNCTION public.get_guest_booking(p_code text, p_token uuid)
 RETURNS TABLE(status text, vehicle_id uuid, booking_number text, pickup_at timestamp with time zone, return_at timestamp with time zone, notes text, customer_name text, customer_email text, customer_phone text, company_id uuid, company_name text, logo_url text, primary_color text, secondary_color text, accent_color text, staff_metadata jsonb, supplementary_evidence_photos jsonb)
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT
    b.status::TEXT,
    b.vehicle_id,
    b.booking_number::TEXT,
    b.pickup_at,
    b.return_at,
    b.notes,
    b.customer_name::TEXT,
    b.customer_email::TEXT,
    b.customer_phone::TEXT,
    b.company_id,
    c.name::TEXT           AS company_name,
    c.logo_url,
    c.primary_color::TEXT,
    c.secondary_color::TEXT,
    c.accent_color::TEXT,
    b.staff_metadata,
    COALESCE(
      (
        SELECT jsonb_agg(
          jsonb_build_object(
            'checklist_type', ci.checklist_type,
            'photo_group',    a.photo_group,
            'photo_path',     a.photo_path,
            'created_at',     a.created_at
          )
          ORDER BY a.created_at
        )
        FROM public.checklist_completion_activity a
        JOIN public.checklist_instances ci ON ci.id = a.checklist_instance_id
        WHERE ci.booking_id = b.id
          AND a.kind = 'photo'
          AND a.photo_group IN ('general', 'damage')
      ),
      '[]'::jsonb
    ) AS supplementary_evidence_photos
  FROM public.bookings b
  JOIN public.companies c ON c.id = b.company_id
  WHERE b.booking_number = p_code
    AND p_token IS NOT NULL
    AND b.guest_access_token = p_token;
$function$;

REVOKE ALL ON FUNCTION public.get_guest_booking(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_guest_booking(text, uuid) TO anon, authenticated, service_role;

COMMIT;
