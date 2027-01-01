-- Rollback of 249 (staff step plans, part B). 249 only ADDS things, so this only drops them;
-- no earlier definition has to be restored. The app from PR B must be rolled back first: it calls
-- resolve_issue, reopen_issue, ask_manager and keep_deposit.
--
-- Kept on purpose: vehicle_issues.resolved_at (already live before 249; 249 only made sure it
-- exists), and deposits already closed with keep_deposit (refund_status 'refunded', amount 0).

BEGIN;

DROP FUNCTION IF EXISTS public.keep_deposit(uuid);
DROP FUNCTION IF EXISTS public.ask_manager(uuid, text);

DROP TRIGGER IF EXISTS trg_push_on_staff_payout ON public.staff_payouts;
DROP FUNCTION IF EXISTS public.push_on_staff_payout();

DROP TRIGGER IF EXISTS trg_push_outbox_time_off_path ON public.push_outbox;
DROP FUNCTION IF EXISTS public.push_outbox_time_off_path();

DROP TRIGGER IF EXISTS trg_push_on_time_off_change ON public.staff_unavailability;
DROP FUNCTION IF EXISTS public.push_on_time_off_change();

DROP FUNCTION IF EXISTS public.reopen_issue(uuid);
DROP FUNCTION IF EXISTS public.resolve_issue(uuid, text);
DROP TRIGGER IF EXISTS trg_vehicle_issues_resolve_guard ON public.vehicle_issues;
DROP FUNCTION IF EXISTS public.vehicle_issues_resolve_guard();
DROP FUNCTION IF EXISTS public.issue_resolve_allowed(uuid, uuid, boolean);

ALTER TABLE public.vehicle_issues DROP CONSTRAINT IF EXISTS vehicle_issues_fix_note_len;
ALTER TABLE public.vehicle_issues DROP COLUMN IF EXISTS fix_note;

-- Queued pushes and company switches of the four new types, then the types.
DELETE FROM public.push_outbox WHERE notification_type IN ('time_off_decided', 'time_off_cancelled', 'pay_recorded', 'manager_needed');
DELETE FROM public.company_notification_settings WHERE notification_type IN ('time_off_decided', 'time_off_cancelled', 'pay_recorded', 'manager_needed');
DELETE FROM public.notification_types WHERE key IN ('time_off_decided', 'time_off_cancelled', 'pay_recorded', 'manager_needed');

COMMIT;
