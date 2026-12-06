-- Migration 126: push notifications, PR 3 (vehicle documents and flagged problems)
--
-- Four new types (company on/off, audience and personal mute work as in 102):
--   compliance_due_soon     a vehicle document expires within its type's warning period;
--                           from 08:00 company time, once per document and expiry date   admins, managers, mechanical
--   compliance_expired      the document's expiry day has come (last 3 days only);
--                           "vehicle blocked" when the type blocks readiness              admins, managers
--   vehicle_issue_reported  instantly when staff flag a new vehicle issue in a checklist
--                           (not to the person who flagged it)                           managers, mechanical
--   guest_report            instantly when a guest reports a problem, an out-of-hours
--                           return or a lost item (guest portal, migration 123)           admins, managers
--
-- Stale check: a queued document push is dropped once the document is renewed (expiry date
-- changed, or a newer row for the same type exists); an issue push once the issue is resolved;
-- a guest-report push once staff have handled the report.
--
-- Re-created from their live 103 definitions: push_still_relevant (four added cases) and
-- run_push_notifications (also queues the document reminders).
-- No service-role key; nothing new is callable by anon. Every query is scoped to the
-- vehicle's or booking's company.
--
-- Rollback: supabase/rollback/126_rollback.sql

BEGIN;

-- ── 1. Types ─────────────────────────────────────────────────────────────────
INSERT INTO public.notification_types (key, default_enabled, default_audience, sort_order) VALUES
  ('compliance_due_soon',    true, ARRAY['admins','managers','mechanical'], 80),
  ('compliance_expired',     true, ARRAY['admins','managers'], 90),
  ('vehicle_issue_reported', true, ARRAY['managers','mechanical'], 100),
  ('guest_report',           true, ARRAY['admins','managers'], 110)
ON CONFLICT (key) DO NOTHING;

-- ── 2. Instant: vehicle issue flagged in a checklist ─────────────────────────
-- Never blocks saving the flag: any error is only logged.
CREATE OR REPLACE FUNCTION public.push_on_vehicle_issue()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_company uuid;
  v_vehicle text;
  v_item    text;
BEGIN
  BEGIN
    SELECT v.company_id, v.name INTO v_company, v_vehicle
    FROM public.vehicles v WHERE v.id = NEW.vehicle_id;
    IF v_company IS NULL THEN
      RETURN NULL;
    END IF;

    SELECT cti.label INTO v_item
    FROM public.checklist_instance_items cii
    JOIN public.checklist_instances ci ON ci.id = cii.instance_id AND ci.company_id = v_company
    JOIN public.checklist_template_items cti ON cti.id = cii.template_item_id
    WHERE cii.id = NEW.source_checklist_item_id;

    IF public.push_enqueue(
         v_company, 'vehicle_issue_reported', 'vehicle_issue_reported:' || NEW.id,
         jsonb_build_object(
           'issue_id', NEW.id,
           'vehicle_id', NEW.vehicle_id,
           'vehicle_name', v_vehicle,
           'item_label', v_item,
           'path', CASE WHEN v_item IS NOT NULL AND NEW.source_checklist_instance_id IS NOT NULL
                        THEN '/staff/checklists/' || NEW.source_checklist_instance_id
                        ELSE '/staff/vehicles/' || NEW.vehicle_id END
         ),
         NULL,
         public.current_staff_profile_id()) > 0 THEN
      PERFORM public.push_wake_delivery();
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'push_on_vehicle_issue failed: %', SQLERRM;
  END;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.push_on_vehicle_issue() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_push_on_vehicle_issue ON public.vehicle_issues;
CREATE TRIGGER trg_push_on_vehicle_issue
  AFTER INSERT ON public.vehicle_issues
  FOR EACH ROW
  WHEN (NEW.resolved = false)
  EXECUTE FUNCTION public.push_on_vehicle_issue();

-- ── 3. Instant: guest report from the guest portal ───────────────────────────
-- Never blocks the guest's report: any error is only logged.
CREATE OR REPLACE FUNCTION public.push_on_guest_report()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_b record;
BEGIN
  BEGIN
    SELECT b.booking_number, b.customer_name,
           (SELECT v.name FROM public.vehicles v WHERE v.id = b.vehicle_id AND v.company_id = b.company_id) AS vehicle_name
    INTO v_b
    FROM public.bookings b
    WHERE b.id = NEW.booking_id AND b.company_id = NEW.company_id;
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;

    IF public.push_enqueue(
         NEW.company_id, 'guest_report', 'guest_report:' || NEW.id,
         jsonb_build_object(
           'report_id', NEW.id,
           'kind', NEW.kind,
           'urgency', NEW.details->>'urgency',
           'booking_id', NEW.booking_id,
           'booking_number', v_b.booking_number,
           'customer_name', v_b.customer_name,
           'vehicle_name', v_b.vehicle_name,
           'path', '/staff/bookings/' || NEW.booking_id
         )) > 0 THEN
      PERFORM public.push_wake_delivery();
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'push_on_guest_report failed: %', SQLERRM;
  END;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.push_on_guest_report() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_push_on_guest_report ON public.guest_reports;
CREATE TRIGGER trg_push_on_guest_report
  AFTER INSERT ON public.guest_reports
  FOR EACH ROW
  EXECUTE FUNCTION public.push_on_guest_report();

-- ── 4. Scheduled: vehicle documents due soon or expired ──────────────────────
-- The cron job calls it for all companies; staff may call it for their own company only.
-- Only the newest row per vehicle and document type counts (older rows are history).
CREATE OR REPLACE FUNCTION public.queue_compliance_pushes(p_company_id uuid DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_total integer := 0;
  r record;
BEGIN
  IF auth.uid() IS NOT NULL
     AND (p_company_id IS NULL OR p_company_id IS DISTINCT FROM public.current_staff_company_id()) THEN
    RAISE EXCEPTION 'no_permission' USING ERRCODE = '42501';
  END IF;

  FOR r IN
    WITH co AS (
      SELECT cs.id AS company_id,
             public.company_tz(cs.id) AS tz,
             (public.get_company_now(cs.id) AT TIME ZONE public.company_tz(cs.id))::date AS today
      FROM public.company_settings cs
      WHERE p_company_id IS NULL OR cs.id = p_company_id
    )
    SELECT vc.id, vc.expiry_date, v.company_id, v.id AS vehicle_id, v.name AS vehicle_name,
           ct.slug, ct.name AS type_name, ct.is_system, ct.blocks_readiness, co.tz, co.today
    FROM co
    JOIN public.vehicles v ON v.company_id = co.company_id
    JOIN public.vehicle_compliance vc ON vc.vehicle_id = v.id
    JOIN public.compliance_types ct
      ON ct.id = vc.compliance_type_id AND ct.is_active
     AND (ct.company_id IS NULL OR ct.company_id = v.company_id)
    WHERE vc.expiry_date IS NOT NULL
      AND vc.expiry_date >= co.today - 2
      AND vc.expiry_date <= co.today + GREATEST(ct.warning_days_before, 0)
      AND NOT EXISTS (SELECT 1 FROM public.vehicle_compliance vc2
                       WHERE vc2.vehicle_id = vc.vehicle_id
                         AND vc2.compliance_type_id = vc.compliance_type_id
                         AND vc2.expiry_date > vc.expiry_date)
  LOOP
    v_total := v_total + public.push_enqueue(
      r.company_id,
      CASE WHEN r.expiry_date > r.today THEN 'compliance_due_soon' ELSE 'compliance_expired' END,
      CASE WHEN r.expiry_date > r.today THEN 'compliance_due_soon:' ELSE 'compliance_expired:' END
        || r.id || ':' || r.expiry_date,
      jsonb_build_object('compliance_id', r.id, 'vehicle_id', r.vehicle_id, 'vehicle_name', r.vehicle_name,
                         'type_slug', r.slug, 'type_name', r.type_name, 'is_system', r.is_system,
                         'blocks', r.blocks_readiness, 'expiry_date', r.expiry_date,
                         'path', '/staff/vehicles/' || r.vehicle_id),
      GREATEST(((now() AT TIME ZONE r.tz)::date + time '08:00') AT TIME ZONE r.tz,
               public.notification_daytime_from(r.tz)));
  END LOOP;

  RETURN v_total;
END;
$$;
REVOKE ALL ON FUNCTION public.queue_compliance_pushes(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.queue_compliance_pushes(uuid) TO authenticated;

-- ── 5. Stale check: as in 103, plus the four new types ───────────────────────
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

-- ── 6. The job: as in 103, plus the document reminders ───────────────────────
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

COMMIT;
