-- 187: Pickup reminder e-mail (competitor gap work, approved by Kevin 2026-12-14).
--
-- A few days before pickup the guest gets one e-mail: when and where, the online check-in link
-- (if check-in is not done yet) and the link to their trip page.
--   * company_settings.pickup_reminder_email: the company's switch. Existing companies start OFF
--     (nobody's guests get a new e-mail without the company choosing it); companies created from
--     now on start ON.
--   * company_settings.pickup_reminder_days: how many days before pickup (1-14, default 3).
--   * bookings.pickup_reminder_sent_at: set once when the e-mail went out, so it is never sent twice.
-- Sent by /api/cron/pickup-reminders (daily), which uses the cron service key like the other
-- crons (approved for this job 2026-12-14). Every read and write there is scoped by company.
-- anon gets nothing new (company_settings has column grants for anon, migration 091).
-- Rollback: supabase/rollback/187_rollback.sql

BEGIN;

ALTER TABLE public.company_settings
  ADD COLUMN IF NOT EXISTS pickup_reminder_email boolean  NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS pickup_reminder_days  smallint NOT NULL DEFAULT 3;

ALTER TABLE public.company_settings DROP CONSTRAINT IF EXISTS company_settings_pickup_reminder_days_check;
ALTER TABLE public.company_settings
  ADD CONSTRAINT company_settings_pickup_reminder_days_check CHECK (pickup_reminder_days BETWEEN 1 AND 14);

-- Existing companies got OFF above; new companies start ON.
ALTER TABLE public.company_settings ALTER COLUMN pickup_reminder_email SET DEFAULT true;

COMMENT ON COLUMN public.company_settings.pickup_reminder_email IS
  '187: send guests one reminder e-mail before pickup (trip page + check-in link).';
COMMENT ON COLUMN public.company_settings.pickup_reminder_days IS
  '187: how many days before pickup the reminder e-mail goes out (1-14).';

ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS pickup_reminder_sent_at timestamptz;

COMMENT ON COLUMN public.bookings.pickup_reminder_sent_at IS
  '187: when the pickup reminder e-mail was sent (set once by the daily cron).';

COMMIT;
