-- Rollback for migration 197: callers back to guest_report_window_open(...) with now(),
-- then drop guest_report_window_open_at. Edits the live definitions; privileges are kept.

DO $do$
DECLARE
  f record;
  v_def text;
BEGIN
  FOR f IN
    SELECT p.oid
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.prosrc LIKE '%public.guest_report_window_open_at(public.get_company_now(v_b.company_id), %'
  LOOP
    v_def := replace(pg_get_functiondef(f.oid),
                     'public.guest_report_window_open_at(public.get_company_now(v_b.company_id), ',
                     'public.guest_report_window_open(');
    EXECUTE v_def;
  END LOOP;
END;
$do$;

DROP FUNCTION IF EXISTS public.guest_report_window_open_at(timestamptz, text, text, timestamptz, timestamptz, text);
