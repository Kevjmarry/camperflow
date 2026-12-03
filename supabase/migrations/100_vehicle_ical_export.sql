-- Migration 100: iCal export per vehicle (booking system, PR 7 of 7)
--
-- What it adds:
--   - vehicle_ical_exports: one secret code per vehicle. The export link is
--     /api/ical/<code>.ics; replacing the code makes the old link stop working.
--     Staff read their own company's codes; admins (current_staff_can_manage) create,
--     replace and delete them. anon has no table access.
--   - get_vehicle_ical(p_token): read-only, callable by anon with the secret code. Returns
--     { vehicle_name, events: [{ uid, start_date, end_date, kind }] } with whole days, return
--     day exclusive (so changeover days stay free), from 30 days ago to 2 years ahead:
--       kind 'booked'      — CamperFlow bookings that are not cancelled
--       kind 'reserved'    — booking requests waiting (not expired) or confirmed without a booking yet
--       kind 'unavailable' — vehicle blocks (maintenance, owner use, …)
--     Anything CamperFlow imported FROM an iCal feed (source_type 'ical') is left out, so two
--     calendars that import each other never echo events back and forth.
--     No guest details. NULL for an unknown code.
--
-- Rollback: supabase/rollback/100_rollback.sql

BEGIN;

CREATE TABLE public.vehicle_ical_exports (
  vehicle_id  uuid PRIMARY KEY REFERENCES public.vehicles(id) ON DELETE CASCADE,
  company_id  uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  token       uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX vehicle_ical_exports_company_idx ON public.vehicle_ical_exports (company_id);

ALTER TABLE public.vehicle_ical_exports ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.vehicle_ical_exports FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.vehicle_ical_exports TO authenticated;

CREATE POLICY vehicle_ical_exports_select ON public.vehicle_ical_exports
  FOR SELECT TO authenticated
  USING (company_id = public.current_staff_company_id());

CREATE POLICY vehicle_ical_exports_insert ON public.vehicle_ical_exports
  FOR INSERT TO authenticated
  WITH CHECK (
    company_id = public.current_staff_company_id()
    AND public.current_staff_can_manage()
    AND EXISTS (SELECT 1 FROM public.vehicles v WHERE v.id = vehicle_id AND v.company_id = public.current_staff_company_id())
  );

CREATE POLICY vehicle_ical_exports_update ON public.vehicle_ical_exports
  FOR UPDATE TO authenticated
  USING      (company_id = public.current_staff_company_id() AND public.current_staff_can_manage())
  WITH CHECK (company_id = public.current_staff_company_id() AND public.current_staff_can_manage());

CREATE POLICY vehicle_ical_exports_delete ON public.vehicle_ical_exports
  FOR DELETE TO authenticated
  USING (company_id = public.current_staff_company_id() AND public.current_staff_can_manage());

CREATE OR REPLACE FUNCTION public.get_vehicle_ical(p_token uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH x AS (
    SELECT e.vehicle_id, e.company_id, v.name AS vehicle_name,
           coalesce(nullif(cs.company_timezone, ''), 'UTC') AS tz
    FROM   public.vehicle_ical_exports e
    JOIN   public.vehicles v ON v.id = e.vehicle_id AND v.company_id = e.company_id
    LEFT JOIN public.company_settings cs ON cs.id = e.company_id
    WHERE  e.token = p_token
  ),
  win AS (
    SELECT current_date - 30 AS from_d, current_date + 730 AS to_d
  ),
  ev AS (
    SELECT 'b-' || b.id::text AS uid,
           (b.pickup_at AT TIME ZONE x.tz)::date AS start_date,
           greatest((b.return_at AT TIME ZONE x.tz)::date, (b.pickup_at AT TIME ZONE x.tz)::date + 1) AS end_date,
           'booked' AS kind
    FROM   x JOIN public.bookings b ON b.vehicle_id = x.vehicle_id AND b.company_id = x.company_id
    WHERE  b.status <> 'cancelled' AND coalesce(b.source_type, '') <> 'ical'
    UNION ALL
    SELECT 'r-' || r.id::text, r.pickup_date, r.return_date, 'reserved'
    FROM   x JOIN public.booking_requests r ON r.vehicle_id = x.vehicle_id AND r.company_id = x.company_id
    WHERE  r.booking_id IS NULL
      AND  (r.status = 'confirmed' OR (r.status = 'pending' AND r.expires_at > now()))
    UNION ALL
    SELECT 'k-' || k.id::text,
           (k.start_at AT TIME ZONE x.tz)::date,
           ((k.end_at - interval '1 microsecond') AT TIME ZONE x.tz)::date + 1,
           'unavailable'
    FROM   x JOIN public.vehicle_blocks k ON k.vehicle_id = x.vehicle_id AND k.company_id = x.company_id
    WHERE  coalesce(k.source_type, '') <> 'ical'
  )
  SELECT jsonb_build_object(
    'vehicle_name', x.vehicle_name,
    'events', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('uid', ev.uid, 'start_date', ev.start_date, 'end_date', ev.end_date, 'kind', ev.kind)
                       ORDER BY ev.start_date)
      FROM ev, win
      WHERE ev.end_date > win.from_d AND ev.start_date < win.to_d AND ev.end_date > ev.start_date), '[]'::jsonb)
  )
  FROM x
$$;

REVOKE ALL ON FUNCTION public.get_vehicle_ical(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_vehicle_ical(uuid) TO anon, authenticated;

COMMIT;
