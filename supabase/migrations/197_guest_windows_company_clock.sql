-- 197: guest report / photo windows follow the company's clock (demo screenshots, 2026-12-19).
--
-- guest_report_window_open() (123/124/130) compares with now(). In the demo, bookings sit around
-- the frozen demo date (company_settings.demo_frozen_date, 31 May 2026), so on the real date the
-- guest trip-photo and pickup/return-photo windows were always closed ("Sharing photos is no
-- longer possible"). Check-in already uses the company clock (get_company_now, 063/155).
--
-- 1. guest_report_window_open_at(p_now, ...): the same rules, with the time passed in.
-- 2. Every function that calls guest_report_window_open(...) on its booking record v_b now calls
--    guest_report_window_open_at(public.get_company_now(v_b.company_id), ...). Done by editing the
--    live definitions (like 147/148/196); privileges are kept. A caller that doesn't read
--    v_b.company_id stops the migration, so nothing changes.
-- get_company_now() is now() for every company without a frozen demo date: real companies are
-- unaffected. The old guest_report_window_open() stays as it was.
-- Rollback: supabase/rollback/197_rollback.sql

CREATE OR REPLACE FUNCTION public.guest_report_window_open_at(p_now timestamptz, p_kind text, p_status text, p_pickup timestamptz, p_return timestamptz, p_tz text)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT p_pickup IS NOT NULL AND p_return IS NOT NULL AND p_now IS NOT NULL AND CASE p_kind
    WHEN 'problem' THEN p_status IN ('confirmed', 'on_rent', 'completed')
                        AND p_now >= p_pickup - interval '1 day' AND p_now <= p_return + interval '1 day'
    WHEN 'self_return' THEN p_status = 'on_rent'
                        AND p_now >= ((p_return AT TIME ZONE p_tz)::date)::timestamp AT TIME ZONE p_tz
                        AND p_now <= p_return + interval '24 hours'
    WHEN 'lost_item' THEN p_status IN ('on_rent', 'completed')
                        AND p_now >= ((p_return AT TIME ZONE p_tz)::date)::timestamp AT TIME ZONE p_tz
                        AND p_now <= p_return + interval '30 days'
    WHEN 'trip_photo' THEN p_status IN ('on_rent', 'completed')
                        AND p_now <= p_return + interval '60 days'
    WHEN 'pickup_photos' THEN p_status IN ('confirmed', 'on_rent')
                        AND p_now >= ((p_pickup AT TIME ZONE p_tz)::date)::timestamp AT TIME ZONE p_tz
                        AND p_now <= p_pickup + interval '24 hours'
    WHEN 'return_photos' THEN p_status IN ('on_rent', 'completed')
                        AND p_now >= ((p_return AT TIME ZONE p_tz)::date)::timestamp AT TIME ZONE p_tz
                        AND p_now <= p_return + interval '24 hours'
    ELSE false END
$$;
REVOKE ALL ON FUNCTION public.guest_report_window_open_at(timestamptz, text, text, timestamptz, timestamptz, text) FROM PUBLIC, anon, authenticated;

DO $do$
DECLARE
  f record;
  v_def text;
  v_n int := 0;
BEGIN
  FOR f IN
    SELECT p.oid, p.proname
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.prosrc LIKE '%public.guest_report_window_open(%'
       AND p.proname NOT IN ('guest_report_window_open', 'guest_report_window_open_at')
  LOOP
    v_def := pg_get_functiondef(f.oid);
    IF position('public.guest_report_window_open(p_kind, v_b.' IN v_def) = 0
       AND position('public.guest_report_window_open(''' IN v_def) = 0 THEN
      RAISE EXCEPTION '197: % calls guest_report_window_open in an unexpected way', f.proname;
    END IF;
    IF v_def !~ 'b\.company_id' THEN
      RAISE EXCEPTION '197: % does not read the booking''s company_id', f.proname;
    END IF;
    v_def := replace(v_def, 'public.guest_report_window_open(',
                     'public.guest_report_window_open_at(public.get_company_now(v_b.company_id), ');
    EXECUTE v_def;
    v_n := v_n + 1;
  END LOOP;
  IF v_n = 0 THEN
    RAISE EXCEPTION '197: no callers found (already applied?)';
  END IF;
  RAISE NOTICE '197: % functions now use the company clock', v_n;
END;
$do$;
