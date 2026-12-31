-- Rollback of 242 (My jobs fixes). Puts back 239's definitions as applied (live since
-- 2026-12-31): job_settle, claim_job, answer_job_time, withdraw_job_claim, push_jobs_on_rent; takes
-- the [242] case out of push_still_relevant; drops job_push_claim, job_restore, the two push types
-- (and their queued pushes) and job_claims.replaced_by.

BEGIN;

CREATE OR REPLACE FUNCTION public.job_settle(p_instance_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_inst   public.checklist_instances%ROWTYPE;
  v_places integer;
  v_now    timestamptz;
  v_row    record;
BEGIN
  SELECT * INTO v_inst FROM public.checklist_instances WHERE id = p_instance_id;
  IF v_inst.id IS NULL THEN RETURN; END IF;
  v_now := COALESCE(public.get_company_now(v_inst.company_id), now());
  v_places := CASE WHEN v_inst.checklist_type = 'mechanical' THEN 1 ELSE 2 END;

  UPDATE public.job_claims
     SET status = 'replaced', reply_by = NULL, updated_at = now()
   WHERE checklist_instance_id = p_instance_id AND status = 'needs_reply' AND reply_by <= v_now;

  -- Keep: people who did not have to answer first, then by who came first.
  FOR v_row IN
    SELECT id FROM (
      SELECT id, row_number() OVER (ORDER BY (answered_at IS NOT NULL), created_at) AS rn
      FROM public.job_claims
      WHERE checklist_instance_id = p_instance_id AND status = 'active' AND NOT is_trainee
    ) x WHERE rn > v_places
  LOOP
    UPDATE public.job_claims SET status = 'replaced', updated_at = now() WHERE id = v_row.id;
  END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION public.job_settle(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.claim_job(p_instance_id uuid, p_planned_at timestamptz)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me       public.staff_profiles%ROWTYPE;
  v_inst     public.checklist_instances%ROWTYPE;
  v_booking  public.bookings%ROWTYPE;
  v_next     timestamptz;
  v_now      timestamptz;
  v_tz       text;
  v_local    timestamp;
  v_places   integer;
  v_live     integer;
  v_jobtime  timestamptz;
  v_trainee  boolean;
  v_reply_by timestamptz;
  v_id       uuid;
  v_row      record;
  v_name     text;
BEGIN
  SELECT * INTO v_me FROM public.staff_profiles WHERE auth_user_id = auth.uid() AND active LIMIT 1;
  IF v_me.profile_id IS NULL THEN
    RETURN jsonb_build_object('error', 'not_staff');
  END IF;
  SELECT * INTO v_inst FROM public.checklist_instances
   WHERE id = p_instance_id AND company_id = v_me.company_id FOR UPDATE;
  IF v_inst.id IS NULL OR v_inst.booking_id IS NULL OR COALESCE(v_inst.checklist_type, '') NOT IN ('cleaning', 'mechanical') THEN
    RETURN jsonb_build_object('error', 'not_found');
  END IF;
  IF v_inst.status = 'completed' THEN
    RETURN jsonb_build_object('error', 'job_done');
  END IF;
  SELECT * INTO v_booking FROM public.bookings WHERE id = v_inst.booking_id AND company_id = v_me.company_id;
  IF v_booking.id IS NULL OR v_booking.status::text IN ('cancelled', 'draft') THEN
    RETURN jsonb_build_object('error', 'booking_not_active');
  END IF;

  v_trainee := v_inst.checklist_type = 'cleaning' AND v_me.is_trainee;
  IF NOT v_trainee AND NOT (CASE WHEN v_inst.checklist_type = 'cleaning' THEN COALESCE(v_me.can_clean, false)
                                 ELSE COALESCE(v_me.can_mechanical, false) END) THEN
    RETURN jsonb_build_object('error', 'not_allowed');
  END IF;

  -- The window: after the return, before the van's next handover, not in the past.
  v_now := COALESCE(public.get_company_now(v_me.company_id), now());
  v_next := public.job_next_pickup(v_booking.id);
  IF p_planned_at IS NULL OR p_planned_at < v_booking.return_at
     OR (v_next IS NOT NULL AND p_planned_at >= v_next)
     OR p_planned_at < v_now - interval '1 hour' THEN
    RETURN jsonb_build_object('error', 'outside_window', 'from', v_booking.return_at, 'until', v_next);
  END IF;

  -- Not inside the person's own time off (approved or waiting for approval).
  v_tz := COALESCE(public.company_tz(v_me.company_id), 'UTC');
  v_local := p_planned_at AT TIME ZONE v_tz;
  IF EXISTS (
    SELECT 1 FROM public.staff_unavailability u
    WHERE u.company_id = v_me.company_id AND u.profile_id = v_me.profile_id
      AND u.status IN ('approved', 'pending')
      AND v_local::date BETWEEN u.start_date AND u.end_date
      AND (u.part = 'full'
           OR (u.part = 'morning' AND v_local::time < time '12:00')
           OR (u.part = 'afternoon' AND v_local::time >= time '12:00')
           OR (u.part = 'hours' AND v_local::time >= u.start_time AND v_local::time < u.end_time))
  ) THEN
    RETURN jsonb_build_object('error', 'time_off');
  END IF;

  PERFORM public.job_settle(v_inst.id);
  IF EXISTS (SELECT 1 FROM public.job_claims
              WHERE checklist_instance_id = v_inst.id AND profile_id = v_me.profile_id
                AND status IN ('active', 'needs_reply')) THEN
    RETURN jsonb_build_object('error', 'already_claimed');
  END IF;

  v_places := CASE WHEN v_inst.checklist_type = 'mechanical' THEN 1 ELSE 2 END;
  v_jobtime := public.job_time(v_inst.id);
  SELECT count(*) INTO v_live FROM public.job_claims
   WHERE checklist_instance_id = v_inst.id AND status IN ('active', 'needs_reply') AND NOT is_trainee;
  v_name := COALESCE(NULLIF(btrim(v_me.name), ''), v_me.email);

  IF v_trainee THEN
    -- Trainees join on top of the places, at the job's time when there is one.
    INSERT INTO public.job_claims (company_id, checklist_instance_id, booking_id, profile_id, job_type, planned_at, is_trainee)
    VALUES (v_me.company_id, v_inst.id, v_booking.id, v_me.profile_id, v_inst.checklist_type,
            COALESCE(v_jobtime, p_planned_at), true)
    RETURNING id INTO v_id;
    RETURN jsonb_build_object('id', v_id, 'status', 'active', 'trainee', true, 'job_time', COALESCE(v_jobtime, p_planned_at));
  END IF;

  IF v_jobtime IS NULL OR p_planned_at < v_jobtime THEN
    -- First claimer, or an earlier time: the job moves to it.
    IF v_jobtime IS NOT NULL THEN
      v_reply_by := GREATEST(LEAST(p_planned_at, v_now + interval '12 hours'), v_now + interval '15 minutes');
      FOR v_row IN
        SELECT id, profile_id FROM public.job_claims
        WHERE checklist_instance_id = v_inst.id AND status IN ('active', 'needs_reply') AND NOT is_trainee
      LOOP
        IF v_places = 1 THEN
          -- One place: the earlier offer takes it at once.
          UPDATE public.job_claims SET status = 'replaced', reply_by = NULL, updated_at = now() WHERE id = v_row.id;
        ELSE
          UPDATE public.job_claims SET status = 'needs_reply', reply_by = v_reply_by, answered_at = NULL, updated_at = now() WHERE id = v_row.id;
        END IF;
        BEGIN
          PERFORM public.push_enqueue_profile(
            v_me.company_id, v_row.profile_id, 'job_time_beaten',
            'job_time_beaten:' || v_inst.id || ':' || extract(epoch FROM p_planned_at)::bigint,
            jsonb_build_object('guest_name', v_name, 'vehicle_name', (SELECT v.name FROM public.vehicles v WHERE v.id = v_booking.vehicle_id),
                               'planned_at', p_planned_at, 'tz', public.company_tz(v_me.company_id), 'path', '/staff/availability'));
        EXCEPTION WHEN OTHERS THEN
          RAISE WARNING 'claim_job push failed: %', SQLERRM;
        END;
      END LOOP;
      -- Trainees follow the job's time.
      UPDATE public.job_claims SET planned_at = p_planned_at, updated_at = now()
       WHERE checklist_instance_id = v_inst.id AND status = 'active' AND is_trainee;
    END IF;
    INSERT INTO public.job_claims (company_id, checklist_instance_id, booking_id, profile_id, job_type, planned_at)
    VALUES (v_me.company_id, v_inst.id, v_booking.id, v_me.profile_id, v_inst.checklist_type, p_planned_at)
    RETURNING id INTO v_id;
  ELSE
    -- Same time or later: join at the job's time while there is a place.
    IF v_live >= v_places THEN
      RETURN jsonb_build_object('error', 'full', 'job_time', v_jobtime);
    END IF;
    INSERT INTO public.job_claims (company_id, checklist_instance_id, booking_id, profile_id, job_type, planned_at)
    VALUES (v_me.company_id, v_inst.id, v_booking.id, v_me.profile_id, v_inst.checklist_type, v_jobtime)
    RETURNING id INTO v_id;
  END IF;

  -- Somebody has it now: the "still unclaimed" reminder is not needed.
  UPDATE public.push_outbox SET status = 'skipped', last_error = 'claimed'
   WHERE company_id = v_me.company_id AND dedupe_key = 'job_unclaimed:' || v_inst.id AND status = 'queued';

  BEGIN
    PERFORM public.push_wake_delivery();
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

  RETURN jsonb_build_object('id', v_id, 'status', 'active', 'trainee', false, 'job_time', public.job_time(v_inst.id));
END;
$$;
REVOKE ALL ON FUNCTION public.claim_job(uuid, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.claim_job(uuid, timestamptz) TO authenticated;

CREATE OR REPLACE FUNCTION public.answer_job_time(p_claim_id uuid, p_accept boolean)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me    public.staff_profiles%ROWTYPE;
  v_claim public.job_claims%ROWTYPE;
  v_time  timestamptz;
BEGIN
  SELECT * INTO v_me FROM public.staff_profiles WHERE auth_user_id = auth.uid() AND active LIMIT 1;
  IF v_me.profile_id IS NULL THEN
    RETURN jsonb_build_object('error', 'not_staff');
  END IF;
  SELECT * INTO v_claim FROM public.job_claims
   WHERE id = p_claim_id AND company_id = v_me.company_id AND profile_id = v_me.profile_id;
  IF v_claim.id IS NULL THEN
    RETURN jsonb_build_object('error', 'not_found');
  END IF;
  PERFORM 1 FROM public.checklist_instances WHERE id = v_claim.checklist_instance_id FOR UPDATE;
  PERFORM public.job_settle(v_claim.checklist_instance_id);
  SELECT * INTO v_claim FROM public.job_claims WHERE id = p_claim_id;
  IF v_claim.status <> 'needs_reply' THEN
    RETURN jsonb_build_object('error', CASE WHEN v_claim.status = 'replaced' THEN 'too_late' ELSE 'no_question' END);
  END IF;

  IF p_accept THEN
    v_time := public.job_time(v_claim.checklist_instance_id);
    UPDATE public.job_claims SET status = 'active', reply_by = NULL, answered_at = now(), planned_at = COALESCE(v_time, planned_at), updated_at = now()
     WHERE id = p_claim_id;
    PERFORM public.job_settle(v_claim.checklist_instance_id);
    SELECT * INTO v_claim FROM public.job_claims WHERE id = p_claim_id;
    RETURN jsonb_build_object('id', p_claim_id, 'status', v_claim.status, 'job_time', public.job_time(v_claim.checklist_instance_id));
  END IF;

  UPDATE public.job_claims SET status = 'withdrawn', reply_by = NULL, updated_at = now() WHERE id = p_claim_id;
  RETURN jsonb_build_object('id', p_claim_id, 'status', 'withdrawn');
END;
$$;
REVOKE ALL ON FUNCTION public.answer_job_time(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.answer_job_time(uuid, boolean) TO authenticated;

CREATE OR REPLACE FUNCTION public.withdraw_job_claim(p_claim_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me    public.staff_profiles%ROWTYPE;
  v_claim public.job_claims%ROWTYPE;
  v_name  text;
BEGIN
  SELECT * INTO v_me FROM public.staff_profiles WHERE auth_user_id = auth.uid() AND active LIMIT 1;
  IF v_me.profile_id IS NULL THEN
    RETURN jsonb_build_object('error', 'not_staff');
  END IF;
  SELECT * INTO v_claim FROM public.job_claims WHERE id = p_claim_id AND company_id = v_me.company_id;
  IF v_claim.id IS NULL
     OR (v_claim.profile_id <> v_me.profile_id AND NOT (v_me.role = 'admin' OR COALESCE(v_me.can_manage, false))) THEN
    RETURN jsonb_build_object('error', 'not_found');
  END IF;
  IF v_claim.status NOT IN ('active', 'needs_reply') THEN
    RETURN jsonb_build_object('error', 'not_live');
  END IF;
  UPDATE public.job_claims SET status = 'withdrawn', reply_by = NULL, updated_at = now() WHERE id = p_claim_id;

  IF NOT v_claim.is_trainee THEN
    SELECT COALESCE(NULLIF(btrim(sp.name), ''), sp.email) INTO v_name FROM public.staff_profiles sp WHERE sp.profile_id = v_claim.profile_id;
    BEGIN
      IF public.push_enqueue(
           v_claim.company_id, 'job_dropped', 'job_dropped:' || v_claim.id,
           jsonb_build_object('guest_name', v_name,
                              'vehicle_name', (SELECT v.name FROM public.bookings b JOIN public.vehicles v ON v.id = b.vehicle_id WHERE b.id = v_claim.booking_id),
                              'planned_at', v_claim.planned_at, 'tz', public.company_tz(v_claim.company_id),
                              'path', '/staff/bookings/' || v_claim.booking_id),
           NULL, v_claim.profile_id) > 0 THEN
        PERFORM public.push_wake_delivery();
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'withdraw_job_claim push failed: %', SQLERRM;
    END;
  END IF;
  RETURN jsonb_build_object('id', p_claim_id, 'status', 'withdrawn');
END;
$$;
REVOKE ALL ON FUNCTION public.withdraw_job_claim(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.withdraw_job_claim(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.push_jobs_on_rent()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_inst  record;
  v_next  timestamptz;
  v_van   text;
  v_any   boolean := false;
  v_tr    record;
BEGIN
  IF NEW.status::text <> 'on_rent' OR OLD.status::text = 'on_rent' THEN
    RETURN NEW;
  END IF;
  BEGIN
    SELECT v.name INTO v_van FROM public.vehicles v WHERE v.id = NEW.vehicle_id;
    v_next := public.job_next_pickup(NEW.id);
    FOR v_inst IN
      SELECT ci.id, ci.checklist_type FROM public.checklist_instances ci
      WHERE ci.booking_id = NEW.id AND ci.company_id = NEW.company_id
        AND ci.checklist_type IN ('cleaning', 'mechanical') AND ci.status <> 'completed'
    LOOP
      IF public.push_enqueue(NEW.company_id, 'job_open', 'job_open:' || v_inst.id,
           jsonb_build_object('vehicle_name', v_van, 'job_type', v_inst.checklist_type,
                              'return_date', NEW.return_at, 'path', '/staff/availability')) > 0 THEN
        v_any := true;
      END IF;
      IF v_inst.checklist_type = 'cleaning' THEN
        FOR v_tr IN
          SELECT sp.profile_id FROM public.staff_profiles sp
          WHERE sp.company_id = NEW.company_id AND sp.active AND sp.is_trainee AND NOT COALESCE(sp.can_clean, false)
        LOOP
          IF public.push_enqueue_profile(NEW.company_id, v_tr.profile_id, 'job_open', 'job_open:' || v_inst.id,
               jsonb_build_object('vehicle_name', v_van, 'job_type', 'cleaning',
                                  'return_date', NEW.return_at, 'path', '/staff/availability')) > 0 THEN
            v_any := true;
          END IF;
        END LOOP;
        IF v_next IS NOT NULL AND v_next - interval '24 hours' > now()
           AND NOT EXISTS (SELECT 1 FROM public.job_claims jc
                            WHERE jc.checklist_instance_id = v_inst.id AND jc.status = 'active' AND NOT jc.is_trainee) THEN
          PERFORM public.push_enqueue(NEW.company_id, 'job_unclaimed', 'job_unclaimed:' || v_inst.id,
            jsonb_build_object('vehicle_name', v_van, 'pickup_date', v_next, 'path', '/staff/availability'),
            v_next - interval '24 hours');
        END IF;
      END IF;
    END LOOP;
    IF v_any THEN
      PERFORM public.push_wake_delivery();
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'push_jobs_on_rent failed: %', SQLERRM;
  END;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.push_jobs_on_rent() FROM PUBLIC, anon, authenticated;

DROP FUNCTION IF EXISTS public.job_restore(uuid);
DROP FUNCTION IF EXISTS public.job_push_claim(uuid, text);

DO $patch$
DECLARE
  fn     oid;
  def    text;
  n      integer;
  added  text := $r$WHEN p_type = 'job_unclaimed' THEN (p_payload->>'instance_id') IS NULL OR EXISTS ( /* [242] still nobody on it */
      SELECT 1 FROM public.checklist_instances ci
      JOIN public.bookings bk ON bk.id = ci.booking_id AND bk.company_id = ci.company_id
      WHERE ci.id = (p_payload->>'instance_id')::uuid
        AND ci.status <> 'completed'
        AND bk.status::text NOT IN ('cancelled', 'draft')
        AND NOT EXISTS (SELECT 1 FROM public.job_claims jc
                         WHERE jc.checklist_instance_id = ci.id AND jc.status = 'active' AND NOT jc.is_trainee))
    ELSE true$r$;
BEGIN
  SELECT CASE WHEN count(*) = 1 THEN min(p.oid) END INTO fn
    FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
   WHERE ns.nspname = 'public' AND p.proname = 'push_still_relevant';
  IF fn IS NULL THEN
    RAISE EXCEPTION 'rollback 242: expected exactly one public.push_still_relevant function';
  END IF;
  def := pg_get_functiondef(fn);
  n := (length(def) - length(replace(def, added, ''))) / length(added);
  IF n = 1 THEN
    EXECUTE replace(def, added, 'ELSE true');
  ELSIF position('[242]' IN def) > 0 THEN
    RAISE EXCEPTION 'rollback 242: push_still_relevant has a changed [242] case; fix it by hand';
  END IF;
END
$patch$;

DELETE FROM public.push_outbox WHERE notification_type IN ('job_replaced', 'job_back');
DELETE FROM public.company_notification_settings WHERE notification_type IN ('job_replaced', 'job_back');
DELETE FROM public.notification_types WHERE key IN ('job_replaced', 'job_back');

DROP INDEX IF EXISTS public.idx_job_claims_replaced_by;
ALTER TABLE public.job_claims DROP COLUMN IF EXISTS replaced_by;

COMMIT;
