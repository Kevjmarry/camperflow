-- Migration 214: nightly job check.
-- 1. cron_runs: one row per scheduled job (sync-calendars, payments, pickup-reminders,
--    purge-id-photos, account-cleanup) with when it last ran, whether that run went well, and its error.
--    System table, no company data. RLS on with NO policies: only the cron routes (service role,
--    already approved for each job) write it; nobody reads it directly.
-- 2. cron_health(): job name, last run, last run ok, overdue. No company data, so anon may call it
--    (the daily GitHub check uses the public anon key, no new secret).
--    Overdue: sync-calendars after 2 hours without a run, the daily jobs after 26 hours.
BEGIN;

CREATE TABLE public.cron_runs (
  job         text PRIMARY KEY,
  last_run_at timestamptz NOT NULL DEFAULT now(),
  last_ok_at  timestamptz,
  ok          boolean NOT NULL DEFAULT true,
  error       text,
  CONSTRAINT cron_runs_job CHECK (job IN ('sync-calendars', 'payments', 'pickup-reminders', 'purge-id-photos', 'account-cleanup')),
  CONSTRAINT cron_runs_error CHECK (error IS NULL OR char_length(error) <= 500)
);

ALTER TABLE public.cron_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cron_runs FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.cron_health()
RETURNS TABLE (job text, last_run_at timestamptz, last_ok boolean, overdue boolean)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT j.job,
         r.last_run_at,
         COALESCE(r.ok, false) AS last_ok,
         (r.last_run_at IS NULL OR r.last_run_at < now() - j.max_gap) AS overdue
  FROM (VALUES
          ('sync-calendars',   interval '2 hours'),
          ('payments',         interval '26 hours'),
          ('pickup-reminders', interval '26 hours'),
          ('purge-id-photos',  interval '26 hours'),
          ('account-cleanup',  interval '26 hours')
       ) AS j(job, max_gap)
  LEFT JOIN public.cron_runs r ON r.job = j.job
  ORDER BY j.job;
$$;

REVOKE EXECUTE ON FUNCTION public.cron_health() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cron_health() TO anon, authenticated;

COMMIT;
