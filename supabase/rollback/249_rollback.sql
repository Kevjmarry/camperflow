-- Rollback of 249 (staff step plans, part B). 249 only ADDS things, so this only drops them;
-- no earlier definition has to be restored. Roll back the PR B app first: it calls
-- resolve_issue, reopen_issue, ask_manager and keep_deposit.
--
-- Lost on purpose: the fix notes (the column goes). Kept: deposits already closed with
-- keep_deposit (refund_status 'refunded', amount 0).

BEGIN;

DROP FUNCTION IF EXISTS public.keep_deposit(uuid);
DROP FUNCTION IF EXISTS public.ask_manager(uuid, text);

DROP FUNCTION IF EXISTS public.reopen_issue(uuid);
DROP FUNCTION IF EXISTS public.resolve_issue(uuid, text);
DROP TRIGGER IF EXISTS trg_vehicle_issues_resolve_guard ON public.vehicle_issues;
DROP FUNCTION IF EXISTS public.vehicle_issues_resolve_guard();
DROP FUNCTION IF EXISTS public.issue_resolve_allowed(uuid, uuid, boolean);

ALTER TABLE public.vehicle_issues DROP CONSTRAINT IF EXISTS vehicle_issues_fix_note_len;
ALTER TABLE public.vehicle_issues DROP COLUMN IF EXISTS fix_note;

DELETE FROM public.push_outbox WHERE notification_type = 'manager_needed';
DELETE FROM public.company_notification_settings WHERE notification_type = 'manager_needed';
DELETE FROM public.notification_types WHERE key = 'manager_needed';

COMMIT;
