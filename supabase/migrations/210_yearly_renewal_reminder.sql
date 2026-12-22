-- Migration 210: the app's own renewal reminder for yearly plans (Kevin, 2026-12-22).
-- Stripe has one "upcoming renewal" e-mail setting for every subscription; it stays at 7 days
-- (fits monthly plans), and CamperFlow e-mails yearly customers 30 days before renewal itself.
--   billing_interval           'month' | 'year', from the subscription's plan price (Stripe webhook)
--   current_period_end         when the paid period ends / the plan renews (Stripe webhook)
--   renewal_reminder_sent_for  the period end the reminder went out for (once per period;
--                              set by the nightly /api/cron/account-cleanup job)
-- Written only by the server (webhook and cron, service role). Staff can read their own company
-- (existing table-level SELECT + RLS); not added to the columns staff may update; anon gets none.
BEGIN;

ALTER TABLE public.companies
  ADD COLUMN billing_interval text CHECK (billing_interval IN ('month', 'year')),
  ADD COLUMN current_period_end timestamptz,
  ADD COLUMN renewal_reminder_sent_for timestamptz;

COMMIT;
