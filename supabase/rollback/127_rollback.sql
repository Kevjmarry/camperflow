-- Rollback for migration 127 (push notifications PR 4: guest pushes).
-- Restores run_push_notifications to its live 126 definition, then drops the guest trigger,
-- functions and tables (guest devices and queued guest pushes are deleted) and removes the
-- four guest types (their company settings go with them, ON DELETE CASCADE).

BEGIN;

-- The job first, so it no longer touches the guest tables.
CREATE OR REPLACE FUNCTION public.run_push_notifications()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.queue_missed_handover_pushes(NULL);
  PERFORM public.queue_booking_reminder_pushes(NULL);
  PERFORM public.queue_compliance_pushes(NULL);

  DELETE FROM public.push_outbox WHERE created_at < now() - interval '30 days';

  IF EXISTS (SELECT 1 FROM public.push_outbox
              WHERE status IN ('queued','sending') AND not_before <= now()) THEN
    PERFORM public.push_wake_delivery();
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.run_push_notifications() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_guest_push_on_staff_reply ON public.guest_reports;

DROP FUNCTION IF EXISTS public.report_guest_push_results(text, jsonb);
DROP FUNCTION IF EXISTS public.claim_guest_push_batch(text, integer);
DROP FUNCTION IF EXISTS public.skip_stale_guest_pushes(uuid);
DROP FUNCTION IF EXISTS public.guest_push_still_relevant(text, uuid);
DROP FUNCTION IF EXISTS public.guest_push_on_staff_reply();
DROP FUNCTION IF EXISTS public.queue_guest_reminder_pushes(uuid);
DROP FUNCTION IF EXISTS public.guest_push_enqueue(uuid, uuid, text, text, jsonb, timestamptz);
DROP FUNCTION IF EXISTS public.unregister_guest_push(text, uuid, text);
DROP FUNCTION IF EXISTS public.register_guest_push(text, uuid, text, text, text, text);
DROP FUNCTION IF EXISTS public.get_guest_push(text, uuid, text);
DROP FUNCTION IF EXISTS public.guest_push_type_enabled(uuid, text);
DROP FUNCTION IF EXISTS public.guest_push_booking(text, uuid);

DROP TABLE IF EXISTS public.guest_push_outbox;
DROP TABLE IF EXISTS public.guest_push_subscriptions;

DELETE FROM public.notification_types
WHERE key IN ('guest_checkin_reminder','guest_pickup_tomorrow','guest_return_tomorrow','guest_staff_reply');

COMMIT;
