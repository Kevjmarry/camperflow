-- Rollback 152: remove the three pushes and put back the live 126/127 definitions.
-- company_notification_settings and push_outbox rows go with the types (ON DELETE CASCADE, 102).
BEGIN;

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
  PERFORM public.queue_guest_reminder_pushes(NULL);

  DELETE FROM public.push_outbox WHERE created_at < now() - interval '30 days';
  DELETE FROM public.guest_push_outbox WHERE created_at < now() - interval '30 days';
  DELETE FROM public.guest_push_subscriptions s
  USING public.bookings b
  WHERE b.id = s.booking_id
    AND (b.status = 'cancelled' OR b.return_at < now() - interval '7 days');

  IF EXISTS (SELECT 1 FROM public.push_outbox
              WHERE status IN ('queued','sending') AND not_before <= now())
     OR EXISTS (SELECT 1 FROM public.guest_push_outbox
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
    WHEN p_type IN ('compliance_due_soon','compliance_expired') THEN EXISTS (
      SELECT 1 FROM public.vehicle_compliance vc
      WHERE vc.id = (p_payload->>'compliance_id')::uuid
        AND vc.expiry_date = (p_payload->>'expiry_date')::date
        AND NOT EXISTS (SELECT 1 FROM public.vehicle_compliance vc2
                         WHERE vc2.vehicle_id = vc.vehicle_id
                           AND vc2.compliance_type_id = vc.compliance_type_id
                           AND vc2.expiry_date > vc.expiry_date))
    WHEN p_type = 'vehicle_issue_reported' THEN EXISTS (
      SELECT 1 FROM public.vehicle_issues vi
      WHERE vi.id = (p_payload->>'issue_id')::uuid AND NOT vi.resolved)
    WHEN p_type = 'guest_report' THEN EXISTS (
      SELECT 1 FROM public.guest_reports gr
      WHERE gr.id = (p_payload->>'report_id')::uuid AND gr.status = 'open')
    ELSE true
  END
$$;
REVOKE ALL ON FUNCTION public.push_still_relevant(text, jsonb) FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_push_on_checkin_done ON public.booking_renters;
DROP FUNCTION IF EXISTS public.push_on_checkin_done();
DROP FUNCTION IF EXISTS public.queue_contract_balance_pushes(uuid);
DELETE FROM public.notification_types WHERE key IN ('contract_unsigned','balance_due','checkin_done');

COMMIT;
