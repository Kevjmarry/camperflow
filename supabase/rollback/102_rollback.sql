-- Rollback for migration 102: restores the live state before 102.
-- Before 102 none of these objects existed, so the rollback removes them (all registered
-- devices, settings and queued pushes are deleted). pg_cron and pg_net stay installed.
-- The Vault secrets 'push_deliver_secret' / 'push_deliver_url' are left in place; delete
-- them in Supabase → Project Settings → Vault if no longer wanted.

SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'push-notifications';

BEGIN;

DROP FUNCTION IF EXISTS public.run_push_notifications();
DROP FUNCTION IF EXISTS public.report_push_results(text, jsonb);
DROP FUNCTION IF EXISTS public.claim_push_batch(text, integer);
DROP FUNCTION IF EXISTS public.queue_missed_handover_pushes(uuid);
DROP FUNCTION IF EXISTS public.push_secret_ok(text);
DROP FUNCTION IF EXISTS public.notification_daytime_from(text);
DROP FUNCTION IF EXISTS public.notification_in_quiet_hours(time, time, text);
DROP FUNCTION IF EXISTS public.notification_audience_matches(text[], text, boolean, boolean, boolean);
DROP FUNCTION IF EXISTS public.register_push_subscription(text, text, text, text, text);

DROP TABLE IF EXISTS public.push_outbox;
DROP TABLE IF EXISTS public.push_subscriptions;
DROP TABLE IF EXISTS public.staff_notification_prefs;
DROP TABLE IF EXISTS public.company_notification_settings;
DROP TABLE IF EXISTS public.notification_types;

DROP FUNCTION IF EXISTS public.current_staff_profile_id();

COMMIT;
