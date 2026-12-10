-- Rollback 151: remove the "Guest sent a message" push.
-- company_notification_settings and push_outbox rows go with the type (ON DELETE CASCADE, 102).
BEGIN;
DROP TRIGGER IF EXISTS trg_push_on_guest_message ON public.guest_feedback;
DROP FUNCTION IF EXISTS public.push_on_guest_message();
DELETE FROM public.notification_types WHERE key = 'guest_message';
COMMIT;
