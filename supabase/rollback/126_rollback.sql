-- Rollback for migration 126 (push notifications PR 3: vehicle documents and flagged problems).
-- Restores push_still_relevant and run_push_notifications to their live 103 definitions,
-- drops the new triggers and functions, and removes the four types. Deleting a type also
-- deletes its company settings (ON DELETE CASCADE); queued pushes of these types are removed.

BEGIN;

DROP TRIGGER IF EXISTS trg_push_on_vehicle_issue ON public.vehicle_issues;
DROP TRIGGER IF EXISTS trg_push_on_guest_report ON public.guest_reports;

-- run_push_notifications first, so the job no longer calls queue_compliance_pushes.
CREATE OR REPLACE FUNCTION public.run_push_notifications()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.queue_missed_handover_pushes(NULL);
  PERFORM public.queue_booking_reminder_pushes(NULL);

  DELETE FROM public.push_outbox WHERE created_at < now() - interval '30 days';

  IF EXISTS (SELECT 1 FROM public.push_outbox
              WHERE status IN ('queued','sending') AND not_before <= now()) THEN
    PERFORM public.push_wake_delivery();
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.run_push_notifications() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.push_still_relevant(p_type text, p_payload jsonb)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT CASE
    WHEN p_type = 'missed_handover' THEN EXISTS (
      SELECT 1 FROM public.ops_bookings ob
      WHERE ob.id = (p_payload->>'booking_id')::uuid
        AND ob.booking_status IN ('confirmed','on_rent') AND NOT ob.handover_checklist_done)
    WHEN p_type = 'handover_tomorrow' THEN EXISTS (
      SELECT 1 FROM public.ops_bookings ob
      WHERE ob.id = (p_payload->>'booking_id')::uuid
        AND ob.booking_status = 'confirmed' AND NOT ob.handover_checklist_done)
    WHEN p_type IN ('return_today','overdue_return') THEN EXISTS (
      SELECT 1 FROM public.ops_bookings ob
      WHERE ob.id = (p_payload->>'booking_id')::uuid
        AND ob.booking_status IN ('confirmed','on_rent') AND NOT ob.return_checklist_done)
    WHEN p_type IN ('new_booking_request','request_expiring') THEN EXISTS (
      SELECT 1 FROM public.booking_requests br
      WHERE br.id = (p_payload->>'request_id')::uuid AND br.status = 'pending')
    WHEN p_type = 'booking_cancelled' THEN EXISTS (
      SELECT 1 FROM public.bookings b
      WHERE b.id = (p_payload->>'booking_id')::uuid AND b.status = 'cancelled')
    ELSE true
  END
$$;
REVOKE ALL ON FUNCTION public.push_still_relevant(text, jsonb) FROM PUBLIC, anon, authenticated;

DROP FUNCTION IF EXISTS public.queue_compliance_pushes(uuid);
DROP FUNCTION IF EXISTS public.push_on_vehicle_issue();
DROP FUNCTION IF EXISTS public.push_on_guest_report();

DELETE FROM public.push_outbox
WHERE notification_type IN ('compliance_due_soon','compliance_expired','vehicle_issue_reported','guest_report');
DELETE FROM public.notification_types
WHERE key IN ('compliance_due_soon','compliance_expired','vehicle_issue_reported','guest_report');

COMMIT;
