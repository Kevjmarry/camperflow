-- Rollback for migration 087: recreates the number-only guest lookup and re-grants the
-- checklist lookup, exactly as live on 2026-12-03 (definitions from pg_get_functiondef).
-- WARNING: re-opens the guessable-booking-number leak. Emergency use only.

BEGIN;

CREATE OR REPLACE FUNCTION public.get_guest_booking_by_code(p_code text)
 RETURNS TABLE(status text, vehicle_id uuid, booking_number text, pickup_at timestamp with time zone, return_at timestamp with time zone, notes text, customer_name text, customer_email text, customer_phone text, company_id uuid, company_name text, logo_url text, primary_color text, secondary_color text, accent_color text, staff_metadata jsonb, supplementary_evidence_photos jsonb)
 LANGUAGE sql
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
  WHERE b.booking_number = p_code;
$function$;

GRANT EXECUTE ON FUNCTION public.get_guest_booking_by_code(text) TO PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_guest_checklists_by_code(text) TO PUBLIC, anon, authenticated, service_role;

COMMIT;
