-- 245: A van problem becomes a job (Kevin 2027-01-01). Builds on 239–244 (applied).
--
-- vehicle_issues gets an owner and a planned time:
--   assigned_profile_id  who is fixing it (a mechanic, or a manager)
--   planned_at           when they plan to do it
--   assigned_by          the profile that gave it out (the owner themselves when they took it)
--   assigned_at          when
-- Kevin's decisions (2027-01-01):
--   * mechanics (can_mechanical) and managers take a problem themselves ("Fix it");
--     managers also give it to any mechanic or manager ("Give to…"); cleaners cannot own one;
--   * a fixed problem is tracked (owner kept, resolved / resolved_at as today) but NOT paid per fix.
-- The owner columns change only through set_issue_owner: every staff member of a company can update
-- vehicle_issues (live policy "Staff can update vehicle issues"), so a trigger refuses any other change
-- to them. Server jobs and the SQL editor (no auth.uid()) are not blocked. The demo reset (demo_restore,
-- run as the signed-in manager) inserts named columns without the owner columns, so it is unaffected.
-- The person given a problem by someone else gets the existing "job_assigned" push (job_type 'problem').
-- set_issue_owner checks the caller's company inside and is REVOKEd from PUBLIC and anon.

BEGIN;

-- ── 1. Owner columns ─────────────────────────────────────────────────────────
ALTER TABLE public.vehicle_issues
  ADD COLUMN IF NOT EXISTS assigned_profile_id uuid REFERENCES public.staff_profiles(profile_id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS planned_at          timestamptz,
  ADD COLUMN IF NOT EXISTS assigned_by         uuid REFERENCES public.staff_profiles(profile_id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS assigned_at         timestamptz;

CREATE INDEX IF NOT EXISTS idx_vehicle_issues_owner_open
  ON public.vehicle_issues (company_id, assigned_profile_id)
  WHERE resolved = false;

-- ── 2. Guard: owner columns only through set_issue_owner ─────────────────────
CREATE OR REPLACE FUNCTION public.vehicle_issues_owner_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  -- pg_trigger_depth() > 1: a cascade (ON DELETE SET NULL when a staff profile is deleted) may clear
  -- the owner columns.
  IF auth.uid() IS NULL OR current_setting('cf.issue_owner', true) = '1' OR pg_trigger_depth() > 1 THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.assigned_profile_id := NULL; NEW.planned_at := NULL; NEW.assigned_by := NULL; NEW.assigned_at := NULL;
    RETURN NEW;
  END IF;
  IF NEW.assigned_profile_id IS DISTINCT FROM OLD.assigned_profile_id
     OR NEW.planned_at IS DISTINCT FROM OLD.planned_at
     OR NEW.assigned_by IS DISTINCT FROM OLD.assigned_by
     OR NEW.assigned_at IS DISTINCT FROM OLD.assigned_at THEN
    RAISE EXCEPTION 'vehicle_issues owner changes go through set_issue_owner' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.vehicle_issues_owner_guard() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_vehicle_issues_owner_guard ON public.vehicle_issues;
CREATE TRIGGER trg_vehicle_issues_owner_guard
  BEFORE INSERT OR UPDATE ON public.vehicle_issues
  FOR EACH ROW EXECUTE FUNCTION public.vehicle_issues_owner_guard();

-- ── 3. set_issue_owner: take, give, move the time, or drop ───────────────────
-- p_profile_id NULL = nobody (drop). Returns {ok, assigned_profile_id, planned_at} or {error}.
-- Errors: not_allowed, not_found, resolved, taken, cannot_fix, bad_time.
CREATE OR REPLACE FUNCTION public.set_issue_owner(
  p_issue_id   uuid,
  p_profile_id uuid,
  p_planned_at timestamptz DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me      public.staff_profiles%ROWTYPE;
  v_target  public.staff_profiles%ROWTYPE;
  v_issue   public.vehicle_issues%ROWTYPE;
  v_manager boolean;
  v_when    timestamptz;
  v_now     timestamptz;
  v_van     text;
BEGIN
  SELECT * INTO v_me FROM public.staff_profiles
   WHERE auth_user_id = auth.uid() AND active AND company_id = public.current_staff_company_id()
   LIMIT 1;
  IF v_me.profile_id IS NULL THEN
    RETURN jsonb_build_object('error', 'not_allowed');
  END IF;
  v_manager := v_me.role = 'admin' OR COALESCE(v_me.can_manage, false);

  SELECT * INTO v_issue FROM public.vehicle_issues
   WHERE id = p_issue_id AND company_id = v_me.company_id
   FOR UPDATE;
  IF v_issue.id IS NULL THEN
    RETURN jsonb_build_object('error', 'not_found');
  END IF;
  IF v_issue.resolved THEN
    RETURN jsonb_build_object('error', 'resolved');
  END IF;

  IF p_profile_id IS NULL THEN
    -- Drop: the owner, or a manager.
    IF NOT v_manager AND v_issue.assigned_profile_id IS DISTINCT FROM v_me.profile_id THEN
      RETURN jsonb_build_object('error', 'not_allowed');
    END IF;
    PERFORM set_config('cf.issue_owner', '1', true);
    UPDATE public.vehicle_issues
       SET assigned_profile_id = NULL, planned_at = NULL, assigned_by = NULL, assigned_at = NULL
     WHERE id = v_issue.id;
    PERFORM set_config('cf.issue_owner', '', true);
    RETURN jsonb_build_object('ok', true, 'assigned_profile_id', NULL, 'planned_at', NULL);
  END IF;

  -- Someone else: managers only. Myself: mechanics and managers, and not over another owner.
  IF p_profile_id <> v_me.profile_id AND NOT v_manager THEN
    RETURN jsonb_build_object('error', 'not_allowed');
  END IF;
  IF NOT v_manager AND v_issue.assigned_profile_id IS NOT NULL AND v_issue.assigned_profile_id <> v_me.profile_id THEN
    RETURN jsonb_build_object('error', 'taken');
  END IF;

  SELECT * INTO v_target FROM public.staff_profiles
   WHERE profile_id = p_profile_id AND company_id = v_me.company_id AND active;
  IF v_target.profile_id IS NULL THEN
    RETURN jsonb_build_object('error', 'not_found');
  END IF;
  IF NOT (COALESCE(v_target.can_mechanical, false) OR v_target.role = 'admin' OR COALESCE(v_target.can_manage, false)) THEN
    RETURN jsonb_build_object('error', 'cannot_fix');
  END IF;

  -- The company clock (demo companies are frozen on their demo date).
  v_now := COALESCE(public.get_company_now(v_me.company_id), now());
  v_when := COALESCE(p_planned_at, v_issue.planned_at, v_now);
  IF v_when < v_now - interval '1 day' OR v_when > v_now + interval '366 days' THEN
    RETURN jsonb_build_object('error', 'bad_time');
  END IF;

  PERFORM set_config('cf.issue_owner', '1', true);
  UPDATE public.vehicle_issues
     SET assigned_profile_id = v_target.profile_id,
         planned_at = v_when,
         assigned_by = v_me.profile_id,
         assigned_at = now()
   WHERE id = v_issue.id;
  PERFORM set_config('cf.issue_owner', '', true);

  -- Given by someone else: tell them (a push problem never blocks the change).
  IF v_target.profile_id <> v_me.profile_id
     AND (v_issue.assigned_profile_id IS DISTINCT FROM v_target.profile_id OR v_issue.planned_at IS DISTINCT FROM v_when) THEN
    BEGIN
      SELECT v.name INTO v_van FROM public.vehicles v WHERE v.id = v_issue.vehicle_id AND v.company_id = v_me.company_id;
      IF public.push_enqueue_profile(v_me.company_id, v_target.profile_id, 'job_assigned',
           'issue_assigned:' || v_issue.id || ':' || extract(epoch FROM v_when)::bigint,
           jsonb_build_object('vehicle_name', v_van, 'job_type', 'problem', 'title', v_issue.title,
                              'planned_at', v_when, 'tz', public.company_tz(v_me.company_id),
                              'path', '/staff/availability')) > 0 THEN
        PERFORM public.push_wake_delivery();
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'set_issue_owner push failed: %', SQLERRM;
    END;
  END IF;

  RETURN jsonb_build_object('ok', true, 'assigned_profile_id', v_target.profile_id, 'planned_at', v_when);
END;
$$;
REVOKE ALL ON FUNCTION public.set_issue_owner(uuid, uuid, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_issue_owner(uuid, uuid, timestamptz) TO authenticated;

COMMIT;
