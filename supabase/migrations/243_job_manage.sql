-- 243: Managers decide who is on a job (Kevin 2026-12-31 night). Builds on 239, 240, 242 (applied).
--
--   1. One trainee per job: a second trainee's claim gets 'trainee_full' (claim_job patched in place
--      against its live definition, with a check for one anchor). Places stay 2 cleaners (1 mechanic).
--   2. manage_job_claim(p_instance_id, p_action, p_profile_id, p_claim_id): managers only.
--        add    → put a person on the job (cleaning: people who clean, or a trainee; mechanical:
--                 people who fix vans), within the places (2 + 1 trainee / 1 mechanic);
--        remove → take a person off;
--        swap   → take one person off and put another on in one step.
--      Before or after the work. After the checklist is done the change also fixes pay: someone
--      put on is counted at their current rate (the manager's exception: no ticks needed), someone
--      taken off no longer counts. A bumped cleaner is not paid unless a manager puts them back.
--      No push: the manager tells the person (the 242 texts speak of an earlier time).
-- Company checked inside; REVOKEd from PUBLIC and anon.

BEGIN;

-- ── 1. claim_job: one trainee per job ([243] patch) ──────────────────────────
DO $patch$
DECLARE
  fn     oid;
  def    text;
  n      integer;
  anchor text := 'IF v_trainee THEN';
  repl   text := $r$IF v_trainee AND EXISTS (SELECT 1 FROM public.job_claims WHERE checklist_instance_id = v_inst.id AND status = 'active' AND is_trainee) THEN /* [243] one trainee per job */
    RETURN jsonb_build_object('error', 'trainee_full');
  END IF;
  IF v_trainee THEN$r$;
BEGIN
  SELECT CASE WHEN count(*) = 1 THEN min(p.oid) END INTO fn
    FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
   WHERE ns.nspname = 'public' AND p.proname = 'claim_job';
  IF fn IS NULL THEN
    RAISE EXCEPTION '243: expected exactly one public.claim_job function';
  END IF;
  def := pg_get_functiondef(fn);
  IF position('[243]' IN def) > 0 THEN
    RAISE EXCEPTION '243: claim_job already has the [243] change';
  END IF;
  n := (length(def) - length(replace(def, anchor, ''))) / length(anchor);
  IF n <> 1 THEN
    RAISE EXCEPTION '243: claim_job expected 1 match of the anchor, found %; the live definition differs', n;
  END IF;
  EXECUTE replace(def, anchor, repl);
END
$patch$;

-- ── 2. manage_job_claim ──────────────────────────────────────────────────────
CREATE FUNCTION public.manage_job_claim(
  p_instance_id uuid,
  p_action      text,
  p_profile_id  uuid DEFAULT NULL,
  p_claim_id    uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me      public.staff_profiles%ROWTYPE;
  v_inst    public.checklist_instances%ROWTYPE;
  v_booking public.bookings%ROWTYPE;
  v_old     public.job_claims%ROWTYPE;
  v_new     public.staff_profiles%ROWTYPE;
  v_trainee boolean;
  v_places  integer;
  v_live    integer;
  v_time    timestamptz;
  v_now     timestamptz;
  v_done    boolean;
  v_id      uuid;
BEGIN
  SELECT * INTO v_me FROM public.staff_profiles WHERE auth_user_id = auth.uid() AND active LIMIT 1;
  IF v_me.profile_id IS NULL OR NOT (v_me.role = 'admin' OR COALESCE(v_me.can_manage, false)) THEN
    RETURN jsonb_build_object('error', 'not_allowed');
  END IF;
  IF p_action IS NULL OR p_action NOT IN ('add', 'remove', 'swap') THEN
    RETURN jsonb_build_object('error', 'invalid_action');
  END IF;
  SELECT * INTO v_inst FROM public.checklist_instances
   WHERE id = p_instance_id AND company_id = v_me.company_id FOR UPDATE;
  IF v_inst.id IS NULL OR v_inst.booking_id IS NULL OR COALESCE(v_inst.checklist_type, '') NOT IN ('cleaning', 'mechanical') THEN
    RETURN jsonb_build_object('error', 'not_found');
  END IF;
  SELECT * INTO v_booking FROM public.bookings WHERE id = v_inst.booking_id AND company_id = v_me.company_id;
  IF v_booking.id IS NULL THEN
    RETURN jsonb_build_object('error', 'not_found');
  END IF;
  v_done := v_inst.status = 'completed';
  v_places := CASE WHEN v_inst.checklist_type = 'mechanical' THEN 1 ELSE 2 END;
  v_now := COALESCE(public.get_company_now(v_me.company_id), now());

  -- Take off (remove, and the first half of swap).
  IF p_action IN ('remove', 'swap') THEN
    SELECT * INTO v_old FROM public.job_claims
     WHERE id = p_claim_id AND company_id = v_me.company_id AND checklist_instance_id = v_inst.id
       AND status IN ('active', 'needs_reply');
    IF v_old.id IS NULL THEN
      RETURN jsonb_build_object('error', 'not_found');
    END IF;
  END IF;

  -- Check the person to put on before changing anything (add, and the second half of swap).
  IF p_action IN ('add', 'swap') THEN
    SELECT * INTO v_new FROM public.staff_profiles
     WHERE profile_id = p_profile_id AND company_id = v_me.company_id AND active;
    IF v_new.profile_id IS NULL THEN
      RETURN jsonb_build_object('error', 'not_found');
    END IF;
    v_trainee := v_inst.checklist_type = 'cleaning' AND v_new.is_trainee;  -- as in claim_job
    IF NOT (CASE WHEN v_inst.checklist_type = 'cleaning' THEN COALESCE(v_new.can_clean, false) OR v_new.is_trainee
                 ELSE COALESCE(v_new.can_mechanical, false) END) THEN
      RETURN jsonb_build_object('error', 'cannot_do');
    END IF;
    IF EXISTS (SELECT 1 FROM public.job_claims
                WHERE checklist_instance_id = v_inst.id AND profile_id = v_new.profile_id
                  AND status IN ('active', 'needs_reply')) THEN
      RETURN jsonb_build_object('error', 'already_on');
    END IF;
    -- Places, not counting the person a swap takes off.
    IF v_trainee THEN
      IF EXISTS (SELECT 1 FROM public.job_claims
                  WHERE checklist_instance_id = v_inst.id AND status = 'active' AND is_trainee
                    AND id IS DISTINCT FROM v_old.id) THEN
        RETURN jsonb_build_object('error', 'trainee_full');
      END IF;
    ELSE
      SELECT count(*) INTO v_live FROM public.job_claims
       WHERE checklist_instance_id = v_inst.id AND status IN ('active', 'needs_reply') AND NOT is_trainee
         AND id IS DISTINCT FROM v_old.id;
      IF v_live >= v_places THEN
        RETURN jsonb_build_object('error', 'full');
      END IF;
    END IF;
  END IF;

  IF v_old.id IS NOT NULL THEN
    UPDATE public.job_claims
       SET status = 'withdrawn', reply_by = NULL, replaced_by = NULL, counted_at = NULL, updated_at = now()
     WHERE id = v_old.id;
    DELETE FROM public.job_pay_lines WHERE claim_id = v_old.id AND company_id = v_me.company_id;
  END IF;

  IF p_action IN ('add', 'swap') THEN
    v_time := COALESCE(public.job_time(v_inst.id), v_old.planned_at, GREATEST(v_booking.return_at, v_now));
    INSERT INTO public.job_claims (company_id, checklist_instance_id, booking_id, profile_id, job_type, planned_at, is_trainee, counted_at)
    VALUES (v_me.company_id, v_inst.id, v_booking.id, v_new.profile_id, v_inst.checklist_type, v_time, v_trainee,
            CASE WHEN v_done THEN now() END)
    RETURNING id INTO v_id;
    IF v_done THEN
      -- The manager's exception after the work: counted at the person's current rate.
      INSERT INTO public.job_pay_lines (claim_id, company_id, profile_id, pay_amount)
      SELECT v_id, v_me.company_id, v_new.profile_id,
             (SELECT CASE WHEN v_inst.checklist_type = 'mechanical' THEN r.per_mechanical ELSE r.per_cleaning END
                FROM public.staff_pay_rates r WHERE r.profile_id = v_new.profile_id AND r.company_id = v_me.company_id)
      ON CONFLICT (claim_id) DO NOTHING;
    END IF;
  END IF;

  RETURN jsonb_build_object('ok', true, 'id', v_id, 'removed', v_old.id, 'counted', v_done);
END;
$$;
REVOKE ALL ON FUNCTION public.manage_job_claim(uuid, text, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.manage_job_claim(uuid, text, uuid, uuid) TO authenticated;

COMMIT;
