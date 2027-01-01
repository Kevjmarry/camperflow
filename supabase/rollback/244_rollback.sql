-- Rollback of 244 (how jobs are given out; managers' people can't be bumped): back to the 243 state.
-- Drops assign_job, puts back 242's push_jobs_on_rent, takes the [244] changes out of claim_job,
-- job_settle, manage_job_claim and push_still_relevant, removes the two push types (with their queued
-- pushes and company switches) and the three columns. Assigned claims stay as ordinary claims.

BEGIN;

DROP FUNCTION IF EXISTS public.assign_job(uuid, uuid, timestamptz, timestamptz, uuid);

-- claim_job: the five [244] changes out.
DO $patch$
DECLARE
  fn  oid;
  def text;
  r1 text := $r$  IF COALESCE((SELECT cs.job_mode FROM public.company_settings cs WHERE cs.id = v_me.company_id), 'assign') = 'assign' THEN
    RETURN jsonb_build_object('error', 'manager_assigns'); /* [244] a manager gives out the jobs */
  END IF;
  v_trainee := v_inst.checklist_type = 'cleaning' AND v_me.is_trainee;$r$;
  a1 text := $a$  v_trainee := v_inst.checklist_type = 'cleaning' AND v_me.is_trainee;$a$;
  r2 text := $r$IF (SELECT count(*) FROM public.job_claims WHERE checklist_instance_id = v_inst.id AND status = 'active' AND NOT is_trainee AND assigned) >= v_places THEN
    RETURN jsonb_build_object('error', 'full', 'job_time', v_jobtime); /* [244] the managers filled the places */
  END IF;
  IF v_jobtime IS NULL OR (p_planned_at < v_jobtime /* [244] first come: no earlier-time bumping */
     AND COALESCE((SELECT cs.job_mode FROM public.company_settings cs WHERE cs.id = v_me.company_id), 'assign') <> 'first_come') THEN$r$;
  a2 text := $a$IF v_jobtime IS NULL OR p_planned_at < v_jobtime THEN$a$;
  r3 text := $r$AND status IN ('active', 'needs_reply') AND NOT is_trainee AND id <> v_id AND NOT assigned /* [244] */$r$;
  a3 text := $a$AND status IN ('active', 'needs_reply') AND NOT is_trainee AND id <> v_id$a$;
  r4 text := $r$AND status = 'active' AND is_trainee AND NOT assigned /* [244] an assigned trainee keeps their window */;$r$;
  a4 text := $a$AND status = 'active' AND is_trainee;$a$;
  r5 text := $r$IF v_places = 1 OR (SELECT count(*) FROM public.job_claims WHERE checklist_instance_id = v_inst.id AND status = 'active' AND NOT is_trainee AND assigned) + 1 >= v_places THEN /* [244] no place left to match */$r$;
  a5 text := $a$IF v_places = 1 THEN$a$;
BEGIN
  SELECT CASE WHEN count(*) = 1 THEN min(p.oid) END INTO fn
    FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
   WHERE ns.nspname = 'public' AND p.proname = 'claim_job';
  IF fn IS NULL THEN
    RAISE EXCEPTION 'rollback 244: expected exactly one public.claim_job function';
  END IF;
  def := pg_get_functiondef(fn);
  IF position('[244]' IN def) = 0 THEN
    RAISE NOTICE 'rollback 244: claim_job has no [244] change';
  ELSIF position(r1 IN def) = 0 OR position(r2 IN def) = 0 OR position(r3 IN def) = 0 OR position(r4 IN def) = 0 OR position(r5 IN def) = 0 THEN
    RAISE EXCEPTION 'rollback 244: claim_job has a changed [244] part; fix it by hand';
  ELSE
    EXECUTE replace(replace(replace(replace(replace(def, r1, a1), r2, a2), r3, a3), r4, a4), r5, a5);
  END IF;
END
$patch$;

-- job_settle: back to its 242 order.
DO $patch$
DECLARE
  fn  oid;
  def text;
  r1 text := $r$ORDER BY (NOT assigned), (answered_at IS NOT NULL), created_at /* [244] */$r$;
  a1 text := $a$ORDER BY (answered_at IS NOT NULL), created_at$a$;
BEGIN
  SELECT CASE WHEN count(*) = 1 THEN min(p.oid) END INTO fn
    FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
   WHERE ns.nspname = 'public' AND p.proname = 'job_settle';
  IF fn IS NULL THEN
    RAISE EXCEPTION 'rollback 244: expected exactly one public.job_settle function';
  END IF;
  def := pg_get_functiondef(fn);
  IF position('[244]' IN def) = 0 THEN
    RAISE NOTICE 'rollback 244: job_settle has no [244] change';
  ELSIF position(r1 IN def) = 0 THEN
    RAISE EXCEPTION 'rollback 244: job_settle has a changed [244] part; fix it by hand';
  ELSE
    EXECUTE replace(def, r1, a1);
  END IF;
END
$patch$;

-- manage_job_claim: no assigned mark, no window.
DO $patch$
DECLARE
  fn  oid;
  def text;
  r1 text := $r$is_trainee, counted_at, assigned, window_end)$r$;
  a1 text := $a$is_trainee, counted_at)$a$;
  r2 text := $r$CASE WHEN v_done THEN now() END, true /* [244] put on by a manager */, CASE WHEN v_time = v_old.planned_at THEN v_old.window_end END)$r$;
  a2 text := $a$CASE WHEN v_done THEN now() END)$a$;
BEGIN
  SELECT CASE WHEN count(*) = 1 THEN min(p.oid) END INTO fn
    FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
   WHERE ns.nspname = 'public' AND p.proname = 'manage_job_claim';
  IF fn IS NULL THEN
    RAISE EXCEPTION 'rollback 244: expected exactly one public.manage_job_claim function';
  END IF;
  def := pg_get_functiondef(fn);
  IF position('[244]' IN def) = 0 THEN
    RAISE NOTICE 'rollback 244: manage_job_claim has no [244] change';
  ELSIF position(r1 IN def) = 0 OR position(r2 IN def) = 0 THEN
    RAISE EXCEPTION 'rollback 244: manage_job_claim has a changed [244] part; fix it by hand';
  ELSE
    EXECUTE replace(replace(def, r1, a1), r2, a2);
  END IF;
END
$patch$;

-- push_still_relevant: the [244] case out.
DO $patch$
DECLARE
  fn  oid;
  def text;
  r1 text := $r$WHEN p_type = 'job_to_assign' THEN (p_payload->>'instance_id') IS NULL OR EXISTS ( /* [244] still nobody on it */
      SELECT 1 FROM public.checklist_instances ci
      JOIN public.bookings bk ON bk.id = ci.booking_id AND bk.company_id = ci.company_id
      WHERE ci.id = (p_payload->>'instance_id')::uuid
        AND ci.status <> 'completed'
        AND bk.status::text NOT IN ('cancelled', 'draft')
        AND NOT EXISTS (SELECT 1 FROM public.job_claims jc
                         WHERE jc.checklist_instance_id = ci.id AND jc.status = 'active' AND NOT jc.is_trainee))
    ELSE true$r$;
  a1 text := $a$ELSE true$a$;
BEGIN
  SELECT CASE WHEN count(*) = 1 THEN min(p.oid) END INTO fn
    FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
   WHERE ns.nspname = 'public' AND p.proname = 'push_still_relevant';
  IF fn IS NULL THEN
    RAISE EXCEPTION 'rollback 244: expected exactly one public.push_still_relevant function';
  END IF;
  def := pg_get_functiondef(fn);
  IF position('[244]' IN def) = 0 THEN
    RAISE NOTICE 'rollback 244: push_still_relevant has no [244] change';
  ELSIF position(r1 IN def) = 0 THEN
    RAISE EXCEPTION 'rollback 244: push_still_relevant has a changed [244] part; fix it by hand';
  ELSE
    EXECUTE replace(def, r1, a1);
  END IF;
END
$patch$;

-- push_jobs_on_rent: 242's definition (live before 244).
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
  v_p     record;
  v_tz    text;
  v_ret   text;
BEGIN
  IF NEW.status::text <> 'on_rent' OR OLD.status::text = 'on_rent' THEN
    RETURN NEW;
  END IF;
  BEGIN
    SELECT v.name INTO v_van FROM public.vehicles v WHERE v.id = NEW.vehicle_id;
    v_next := public.job_next_pickup(NEW.id);
    v_tz := COALESCE(public.company_tz(NEW.company_id), 'UTC');
    v_ret := to_char(NEW.return_at AT TIME ZONE v_tz, 'YYYY-MM-DD');  -- [242] company's local day
    FOR v_inst IN
      SELECT ci.id, ci.checklist_type FROM public.checklist_instances ci
      WHERE ci.booking_id = NEW.id AND ci.company_id = NEW.company_id
        AND ci.checklist_type IN ('cleaning', 'mechanical') AND ci.status <> 'completed'
    LOOP
      -- [242] the job's own trade only: cleanings to people who clean and trainees, mechanical
      -- jobs to people who fix vans (push_enqueue_profile checks switch, mute and subscription).
      FOR v_p IN
        SELECT sp.profile_id FROM public.staff_profiles sp
        WHERE sp.company_id = NEW.company_id AND sp.active
          AND CASE WHEN v_inst.checklist_type = 'cleaning'
                   THEN COALESCE(sp.can_clean, false) OR sp.is_trainee
                   ELSE COALESCE(sp.can_mechanical, false) END
      LOOP
        IF public.push_enqueue_profile(NEW.company_id, v_p.profile_id, 'job_open', 'job_open:' || v_inst.id,
             jsonb_build_object('vehicle_name', v_van, 'job_type', v_inst.checklist_type,
                                'return_date', v_ret, 'path', '/staff/availability')) > 0 THEN
          v_any := true;
        END IF;
      END LOOP;
      IF v_inst.checklist_type = 'cleaning'
         AND v_next IS NOT NULL AND v_next - interval '24 hours' > now()
         AND NOT EXISTS (SELECT 1 FROM public.job_claims jc
                          WHERE jc.checklist_instance_id = v_inst.id AND jc.status = 'active' AND NOT jc.is_trainee) THEN
        PERFORM public.push_enqueue(NEW.company_id, 'job_unclaimed', 'job_unclaimed:' || v_inst.id,
          jsonb_build_object('vehicle_name', v_van, 'instance_id', v_inst.id,
                             'pickup_date', to_char(v_next AT TIME ZONE v_tz, 'YYYY-MM-DD'),
                             'path', '/staff/availability'),
          v_next - interval '24 hours');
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

DELETE FROM public.push_outbox WHERE notification_type IN ('job_assigned', 'job_to_assign');
DELETE FROM public.company_notification_settings WHERE notification_type IN ('job_assigned', 'job_to_assign');
DELETE FROM public.notification_types WHERE key IN ('job_assigned', 'job_to_assign');

ALTER TABLE public.job_claims DROP COLUMN IF EXISTS assigned;
ALTER TABLE public.job_claims DROP COLUMN IF EXISTS window_end;
ALTER TABLE public.company_settings DROP CONSTRAINT IF EXISTS company_settings_job_mode_check;
ALTER TABLE public.company_settings DROP COLUMN IF EXISTS job_mode;

COMMIT;
