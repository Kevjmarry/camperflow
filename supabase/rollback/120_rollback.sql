-- Rollback for migration 120 (guest portal PR 2: trip info).
-- Restores get_guest_booking (086) and get_guest_trip_status (110) exactly as they were live, then
-- drops the new functions, the arrival table and the new columns. Arrival details and co-driver
-- links are lost.

BEGIN;

DROP FUNCTION IF EXISTS public.guest_group_link(text, uuid, boolean);
DROP FUNCTION IF EXISTS public.guest_save_arrival(text, uuid, jsonb);
DROP FUNCTION IF EXISTS public.get_guest_trip_info(text, uuid);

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

DROP TABLE IF EXISTS public.booking_arrival_details;
DROP INDEX IF EXISTS public.bookings_guest_group_token;
ALTER TABLE public.bookings DROP COLUMN IF EXISTS guest_group_token;
ALTER TABLE public.company_settings
  DROP COLUMN IF EXISTS mileage_km_per_day,
  DROP COLUMN IF EXISTS mileage_extra_km_price,
  DROP COLUMN IF EXISTS guest_arrival_form_enabled;

COMMIT;
