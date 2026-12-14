-- Rollback 187: remove the pickup reminder e-mail settings and the sent flag.
-- Deploy the app without /api/cron/pickup-reminders first (or it fails on the missing columns).

BEGIN;
ALTER TABLE public.bookings DROP COLUMN IF EXISTS pickup_reminder_sent_at;
ALTER TABLE public.company_settings DROP CONSTRAINT IF EXISTS company_settings_pickup_reminder_days_check;
ALTER TABLE public.company_settings DROP COLUMN IF EXISTS pickup_reminder_days;
ALTER TABLE public.company_settings DROP COLUMN IF EXISTS pickup_reminder_email;
COMMIT;
