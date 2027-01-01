-- 244: How a company gives out cleaning and repair jobs (Kevin 2027-01-01). Builds on 239–243 (applied).
--
-- company_settings.job_mode:
--   'assign'     (default) a manager gives each job to a person with a time window (assign_job);
--                staff cannot claim; a van going on rent tells the managers (job_to_assign).
--   'first_come' staff claim open jobs; once the places are taken it is full; no earlier-time bumping
--                (someone joining takes the time already planned).
--   'earliest'   239's rules: an earlier time wins and the others are asked to match (Epic Vans).
-- Only Epic Vans starts on 'earliest'; every other company starts on 'assign'.
-- A manager can assign in every mode (Epic Vans too). Anyone a manager puts on a job (assign_job, or
-- 243's add/swap) is marked job_claims.assigned and is never bumped or trimmed by an earlier time: if
-- managers filled all the places, the job is full.
-- Places (2 cleaners + 1 trainee, 1 mechanic), the manager's add/remove/swap (243) and pay (240) work
-- the same in every mode. "Can't do it" is the existing withdraw_job_claim (tells the managers).
-- claim_job and push_still_relevant are patched in place against their live definitions (marker [244]).
-- New functions check the caller's company inside and are REVOKEd from PUBLIC and anon.

BEGIN;

-- ── 1. The setting and the time window ───────────────────────────────────────
ALTER TABLE public.company_settings
  ADD COLUMN IF NOT EXISTS job_mode text NOT NULL DEFAULT 'assign';
ALTER TABLE public.company_settings
  DROP CONSTRAINT IF EXISTS company_settings_job_mode_check;
ALTER TABLE public.company_settings
  ADD CONSTRAINT company_settings_job_mode_check CHECK (job_mode IN ('assign', 'first_come', 'earliest'));
UPDATE public.company_settings SET job_mode = 'earliest'
 WHERE id = '4063a887-f41f-4200-bf93-9eceeb7123d6';  -- Epic Vans keeps "earlier time wins"

-- The end of an assigned time window (planned_at is its start). Empty for claimed jobs.
ALTER TABLE public.job_claims
  ADD COLUMN IF NOT EXISTS window_end timestamptz;
-- Put on by a manager: an earlier time never bumps this person.
ALTER TABLE public.job_claims
  ADD COLUMN IF NOT EXISTS assigned boolean NOT NULL DEFAULT false;

-- ── 2. Push types ────────────────────────────────────────────────────────────
INSERT INTO public.notification_types (key, default_enabled, default_audience, sort_order) VALUES
  ('job_assigned',  true, ARRAY['cleaning','mechanical'], 205),
  ('job_to_assign', true, ARRAY['admins','managers'],     225)
ON CONFLICT (key) DO NOTHING;

-- ── 3. claim_job: the mode decides ([244] patch, two anchors) ─────────────────
DO $patch$
DECLARE
  fn   oid;
  def  text;
  a1   text := $a$  v_trainee := v_inst.checklist_type = 'cleaning' AND v_me.is_trainee;$a$;
  r1   text := $r$  IF COALESCE((SELECT cs.job_mode FROM public.company_settings cs WHERE cs.id = v_me.company_id), 'assign') = 'assign' THEN
    RETURN jsonb_build_object('error', 'manager_assigns'); /* [244] a manager gives out the jobs */
  END IF;
  v_trainee := v_inst.checklist_type = 'cleaning' AND v_me.is_trainee;$r$;
  a2   text := 'IF v_jobtime IS NULL OR p_planned_at < v_jobtime THEN';
  r2   text := $r$IF (SELECT count(*) FROM public.job_claims WHERE checklist_instance_id = v_inst.id AND status = 'active' AND NOT is_trainee AND assigned) >= v_places THEN
    RETURN jsonb_build_object('error', 'full', 'job_time', v_jobtime); /* [244] the managers filled the places */
  END IF;
  IF v_jobtime IS NULL OR (p_planned_at < v_jobtime /* [244] first come: no earlier-time bumping */
     AND COALESCE((SELECT cs.job_mode FROM public.company_settings cs WHERE cs.id = v_me.company_id), 'assign') <> 'first_come') THEN$r$;
  a3   text := $a$AND status IN ('active', 'needs_reply') AND NOT is_trainee AND id <> v_id$a$;
  r3   text := $r$AND status IN ('active', 'needs_reply') AND NOT is_trainee AND id <> v_id AND NOT assigned /* [244] */$r$;
  a4   text := $a$AND status = 'active' AND is_trainee;$a$;
  r4   text := $r$AND status = 'active' AND is_trainee AND NOT assigned /* [244] an assigned trainee keeps their window */;$r$;
  a5   text := 'IF v_places = 1 THEN';
  r5   text := $r$IF v_places = 1 OR (SELECT count(*) FROM public.job_claims WHERE checklist_instance_id = v_inst.id AND status = 'active' AND NOT is_trainee AND assigned) + 1 >= v_places THEN /* [244] no place left to match */$r$;
BEGIN
  SELECT CASE WHEN count(*) = 1 THEN min(p.oid) END INTO fn
    FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
   WHERE ns.nspname = 'public' AND p.proname = 'claim_job';
  IF fn IS NULL THEN
    RAISE EXCEPTION '244: expected exactly one public.claim_job function';
  END IF;
  def := pg_get_functiondef(fn);
  IF position('[244]' IN def) > 0 THEN
    RAISE EXCEPTION '244: claim_job already has the [244] change';
  END IF;
  IF (length(def) - length(replace(def, a1, ''))) / length(a1) <> 1 THEN
    RAISE EXCEPTION '244: claim_job anchor 1 not found exactly once; the live definition differs';
  END IF;
  IF (length(def) - length(replace(def, a2, ''))) / length(a2) <> 1 THEN
    RAISE EXCEPTION '244: claim_job anchor 2 not found exactly once; the live definition differs';
  END IF;
  IF (length(def) - length(replace(def, a3, ''))) / length(a3) <> 1 THEN
    RAISE EXCEPTION '244: claim_job anchor 3 not found exactly once; the live definition differs';
  END IF;
  IF (length(def) - length(replace(def, a4, ''))) / length(a4) <> 1 THEN
    RAISE EXCEPTION '244: claim_job anchor 4 not found exactly once; the live definition differs';
  END IF;
  IF (length(def) - length(replace(def, a5, ''))) / length(a5) <> 1 THEN
    RAISE EXCEPTION '244: claim_job anchor 5 not found exactly once; the live definition differs';
  END IF;
  EXECUTE replace(replace(replace(replace(replace(def, a1, r1), a2, r2), a3, r3), a4, r4), a5, r5);
END
$patch$;

-- ── 3b. job_settle keeps the people managers put on first ([244] patch) ─────
DO $patch$
DECLARE
  fn  oid;
  def text;
  a   text := 'ORDER BY (answered_at IS NOT NULL), created_at';
  r   text := 'ORDER BY (NOT assigned), (answered_at IS NOT NULL), created_at /* [244] */';
BEGIN
  SELECT CASE WHEN count(*) = 1 THEN min(p.oid) END INTO fn
    FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
   WHERE ns.nspname = 'public' AND p.proname = 'job_settle';
  IF fn IS NULL THEN
    RAISE EXCEPTION '244: expected exactly one public.job_settle function';
  END IF;
  def := pg_get_functiondef(fn);
  IF position('[244]' IN def) > 0 THEN
    RAISE EXCEPTION '244: job_settle already has the [244] change';
  END IF;
  IF (length(def) - length(replace(def, a, ''))) / length(a) <> 1 THEN
    RAISE EXCEPTION '244: job_settle anchor not found exactly once; the live definition differs';
  END IF;
  EXECUTE replace(def, a, r);
END
$patch$;

-- ── 3c. manage_job_claim: a person a manager adds is marked assigned ([244] patch) ─
DO $patch$
DECLARE
  fn  oid;
  def text;
  a1  text := 'is_trainee, counted_at)';
  r1  text := 'is_trainee, counted_at, assigned, window_end)';
  a2  text := 'CASE WHEN v_done THEN now() END)';
  r2  text := 'CASE WHEN v_done THEN now() END, true /* [244] put on by a manager */, CASE WHEN v_time = v_old.planned_at THEN v_old.window_end END)';
BEGIN
  SELECT CASE WHEN count(*) = 1 THEN min(p.oid) END INTO fn
    FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
   WHERE ns.nspname = 'public' AND p.proname = 'manage_job_claim';
  IF fn IS NULL THEN
    RAISE EXCEPTION '244: expected exactly one public.manage_job_claim function';
  END IF;
  def := pg_get_functiondef(fn);
  IF position('[244]' IN def) > 0 THEN
    RAISE EXCEPTION '244: manage_job_claim already has the [244] change';
  END IF;
  IF (length(def) - length(replace(def, a1, ''))) / length(a1) <> 1
     OR (length(def) - length(replace(def, a2, ''))) / length(a2) <> 1 THEN
    RAISE EXCEPTION '244: manage_job_claim anchors not found exactly once; the live definition differs';
  END IF;
  EXECUTE replace(replace(def, a1, r1), a2, r2);
END
$patch$;

-- ── 4. assign_job: a manager gives a job to a person with a time window ───────
-- New person: the same checks as 243's add (can do it, not on it yet, places, one trainee), then the
-- window is set and the person gets a push. An existing claim (p_claim_id): only its window changes.
CREATE FUNCTION public.assign_job(
  p_instance_id uuid,
  p_profile_id  uuid,
  p_start       timestamptz,
  p_end         timestamptz,
  p_claim_id    uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me    public.staff_profiles%ROWTYPE;
  v_claim public.job_claims%ROWTYPE;
  v_res   jsonb;
  v_id    uuid;
  v_van   text;
  v_type  text;
BEGIN
  SELECT * INTO v_me FROM public.staff_profiles WHERE auth_user_id = auth.uid() AND active LIMIT 1;
  IF v_me.profile_id IS NULL OR NOT (v_me.role = 'admin' OR COALESCE(v_me.can_manage, false)) THEN
    RETURN jsonb_build_object('error', 'not_allowed');
  END IF;
  IF p_start IS NULL OR p_end IS NULL OR p_end <= p_start THEN
    RETURN jsonb_build_object('error', 'bad_window');
  END IF;

  IF p_claim_id IS NULL THEN
    v_res := public.manage_job_claim(p_instance_id, 'add', p_profile_id, NULL);
    IF v_res ? 'error' THEN
      RETURN v_res;
    END IF;
    v_id := (v_res->>'id')::uuid;
  ELSE
    SELECT * INTO v_claim FROM public.job_claims
     WHERE id = p_claim_id AND company_id = v_me.company_id AND checklist_instance_id = p_instance_id
       AND status IN ('active', 'needs_reply')
     FOR UPDATE;
    IF v_claim.id IS NULL THEN
      RETURN jsonb_build_object('error', 'not_found');
    END IF;
    -- The other people managers put on must leave this person a place.
    IF NOT v_claim.is_trainee AND (SELECT count(*) FROM public.job_claims
          WHERE checklist_instance_id = p_instance_id AND status = 'active' AND NOT is_trainee AND assigned AND id <> v_claim.id)
        >= (SELECT CASE WHEN ci.checklist_type = 'mechanical' THEN 1 ELSE 2 END FROM public.checklist_instances ci WHERE ci.id = p_instance_id) THEN
      RETURN jsonb_build_object('error', 'full');
    END IF;
    v_id := v_claim.id;
  END IF;

  UPDATE public.job_claims
     SET planned_at = p_start, window_end = p_end, assigned = true, status = 'active', reply_by = NULL, replaced_by = NULL, updated_at = now()
   WHERE id = v_id AND company_id = v_me.company_id
  RETURNING * INTO v_claim;
  -- Over the places now (a reply turned active): the people managers put on stay, others make room.
  PERFORM public.job_settle(p_instance_id);

  BEGIN
    SELECT v.name, ci.checklist_type INTO v_van, v_type
      FROM public.checklist_instances ci
      JOIN public.bookings b ON b.id = ci.booking_id AND b.company_id = ci.company_id
      LEFT JOIN public.vehicles v ON v.id = b.vehicle_id
     WHERE ci.id = p_instance_id AND ci.company_id = v_me.company_id;
    IF public.push_enqueue_profile(v_me.company_id, v_claim.profile_id, 'job_assigned',
         'job_assigned:' || v_id || ':' || extract(epoch FROM p_start)::bigint || ':' || extract(epoch FROM p_end)::bigint,
         jsonb_build_object('vehicle_name', v_van, 'job_type', v_type, 'planned_at', p_start, 'window_end', p_end,
                            'tz', public.company_tz(v_me.company_id), 'path', '/staff/availability')) > 0 THEN
      PERFORM public.push_wake_delivery();
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'assign_job push failed: %', SQLERRM;
  END;

  RETURN jsonb_build_object('ok', true, 'id', v_id, 'counted', COALESCE(v_res->>'counted', 'false')::boolean);
END;
$$;
REVOKE ALL ON FUNCTION public.assign_job(uuid, uuid, timestamptz, timestamptz, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.assign_job(uuid, uuid, timestamptz, timestamptz, uuid) TO authenticated;

-- ── 5. A van going on rent: staff (claim modes) or managers (assign mode) ─────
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
  v_mode  text;
BEGIN
  IF NEW.status::text <> 'on_rent' OR OLD.status::text = 'on_rent' THEN
    RETURN NEW;
  END IF;
  BEGIN
    SELECT v.name INTO v_van FROM public.vehicles v WHERE v.id = NEW.vehicle_id;
    v_next := public.job_next_pickup(NEW.id);
    v_tz := COALESCE(public.company_tz(NEW.company_id), 'UTC');
    v_ret := to_char(NEW.return_at AT TIME ZONE v_tz, 'YYYY-MM-DD');  -- [242] company's local day
    v_mode := COALESCE((SELECT cs.job_mode FROM public.company_settings cs WHERE cs.id = NEW.company_id), 'assign');
    FOR v_inst IN
      SELECT ci.id, ci.checklist_type FROM public.checklist_instances ci
      WHERE ci.booking_id = NEW.id AND ci.company_id = NEW.company_id
        AND ci.checklist_type IN ('cleaning', 'mechanical') AND ci.status <> 'completed'
    LOOP
      IF v_mode = 'assign' THEN
        -- [244] the managers give the job out.
        FOR v_p IN
          SELECT sp.profile_id FROM public.staff_profiles sp
          WHERE sp.company_id = NEW.company_id AND sp.active
            AND (sp.role = 'admin' OR COALESCE(sp.can_manage, false))
        LOOP
          IF public.push_enqueue_profile(NEW.company_id, v_p.profile_id, 'job_to_assign', 'job_to_assign:' || v_inst.id,
               jsonb_build_object('vehicle_name', v_van, 'job_type', v_inst.checklist_type, 'instance_id', v_inst.id,
                                  'return_date', v_ret, 'path', '/staff/availability')) > 0 THEN
            v_any := true;
          END IF;
        END LOOP;
      ELSE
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
      END IF;
      IF v_inst.checklist_type = 'cleaning'
         AND v_next IS NOT NULL AND v_next - interval '24 hours' > now()
         AND NOT EXISTS (SELECT 1 FROM public.job_claims jc
                          WHERE jc.checklist_instance_id = v_inst.id AND jc.status = 'active' AND NOT jc.is_trainee) THEN
        IF v_mode = 'assign' THEN
          -- [244] reminder to the managers, 24 h before the next handover, if still nobody is on it.
          FOR v_p IN
            SELECT sp.profile_id FROM public.staff_profiles sp
            WHERE sp.company_id = NEW.company_id AND sp.active
              AND (sp.role = 'admin' OR COALESCE(sp.can_manage, false))
          LOOP
            PERFORM public.push_enqueue_profile(NEW.company_id, v_p.profile_id, 'job_to_assign', 'job_to_assign_due:' || v_inst.id,
              jsonb_build_object('vehicle_name', v_van, 'job_type', v_inst.checklist_type, 'instance_id', v_inst.id,
                                 'pickup_date', to_char(v_next AT TIME ZONE v_tz, 'YYYY-MM-DD'),
                                 'path', '/staff/availability'),
              v_next - interval '24 hours');
          END LOOP;
        ELSE
          PERFORM public.push_enqueue(NEW.company_id, 'job_unclaimed', 'job_unclaimed:' || v_inst.id,
            jsonb_build_object('vehicle_name', v_van, 'instance_id', v_inst.id,
                               'pickup_date', to_char(v_next AT TIME ZONE v_tz, 'YYYY-MM-DD'),
                               'path', '/staff/availability'),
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

-- ── 6. push_still_relevant: "give this job out" only while nobody is on it ([244] patch) ─
DO $patch$
DECLARE
  fn     oid;
  def    text;
  n      integer;
  anchor text := 'ELSE true';
  repl   text := $r$WHEN p_type = 'job_to_assign' THEN (p_payload->>'instance_id') IS NULL OR EXISTS ( /* [244] still nobody on it */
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
    RAISE EXCEPTION '244: expected exactly one public.push_still_relevant function';
  END IF;
  def := pg_get_functiondef(fn);
  IF position('[244]' IN def) > 0 THEN
    RAISE EXCEPTION '244: push_still_relevant already has the [244] change';
  END IF;
  n := (length(def) - length(replace(def, anchor, ''))) / length(anchor);
  IF n <> 1 THEN
    RAISE EXCEPTION '244: push_still_relevant expected 1 match of the anchor, found %; the live definition differs', n;
  END IF;
  EXECUTE replace(def, anchor, repl);
END
$patch$;

COMMIT;
