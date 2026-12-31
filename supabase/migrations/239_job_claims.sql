-- 239: Job claims, "My jobs" (Kevin 2026-12-31).
--
-- Cleaners and mechanics claim a booking's cleaning / mechanical checklist and say when they will do
-- it: after the van's return and before that van's next handover.
--   1. staff_profiles.is_trainee (default false; only a manager may change it, like can_clean).
--   2. job_claims: one row per person per job, always scoped to a company. Staff of the company read
--      them (booking page, Operations, My jobs); nobody writes directly: only the functions below.
--   3. Rules (claim_job / answer_job_time / withdraw_job_claim, company checked inside):
--      - cleaning has 2 places, mechanical 1; first come first served; the first claimer sets the time;
--      - a later time joins at the job's time; an EARLIER time moves the job to it and the others are
--        asked to accept (reply_by); whoever declines or does not answer in time loses the place;
--      - a full cleaning still takes an earlier offer; if both others accept, the later original
--        claimer is replaced; a mechanical job (1 place) goes to the earlier offer at once;
--      - trainees join any cleaning on top of the places and never move the time;
--      - no claim inside the person's own time off (approved or waiting).
--      Expired replies are settled whenever a job is read or changed (no cron).
--   4. list_job_board: open and claimed jobs with their windows, for My jobs.
--   5. Pushes: job_open (van out on rent), job_time_beaten (to one person), job_unclaimed
--      (24 h before the next handover, skipped once someone claims), job_dropped (to managers).
--      push_enqueue_profile queues a push for one person (same company setting / mute / subscription
--      checks as push_enqueue). push_still_relevant is not changed.
-- No service-role key; every function REVOKEd from PUBLIC and anon.

BEGIN;

-- ── 1. Trainee flag ──────────────────────────────────────────────────────────
ALTER TABLE public.staff_profiles
  ADD COLUMN IF NOT EXISTS is_trainee boolean NOT NULL DEFAULT false;

-- staff_profiles_lock_guard (232) + is_trainee in the manager-only list.
CREATE OR REPLACE FUNCTION public.staff_profiles_lock_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  -- No signed-in user = service role, SQL editor or migrations.
  IF auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;

  -- [232] The support switch functions move a login (SECURITY DEFINER, never 'authenticated').
  IF current_setting('cf.support_switch', true) = 'on' AND current_user <> 'authenticated' THEN
    RETURN NEW;
  END IF;

  IF NEW.company_id IS DISTINCT FROM OLD.company_id
     OR NEW.auth_user_id IS DISTINCT FROM OLD.auth_user_id THEN
    RAISE EXCEPTION 'The company and login of a staff profile cannot be changed' USING ERRCODE = '42501';
  END IF;

  IF (NEW.role IS DISTINCT FROM OLD.role
      OR NEW.can_manage IS DISTINCT FROM OLD.can_manage
      OR NEW.can_clean IS DISTINCT FROM OLD.can_clean
      OR NEW.can_mechanical IS DISTINCT FROM OLD.can_mechanical
      OR NEW.is_trainee IS DISTINCT FROM OLD.is_trainee /* [239] */
      OR NEW.active IS DISTINCT FROM OLD.active)
     AND NOT (coalesce(public.current_user_can_manage_staff(), false)
              AND OLD.company_id = public.current_staff_company_id()) THEN
    RAISE EXCEPTION 'Only a manager can change roles, permissions or active status' USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.staff_profiles_lock_guard() FROM PUBLIC, anon, authenticated;

-- ── 2. job_claims ────────────────────────────────────────────────────────────
CREATE TABLE public.job_claims (
  id                    uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id            uuid        NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  checklist_instance_id uuid        NOT NULL REFERENCES public.checklist_instances(id) ON DELETE CASCADE,
  booking_id            uuid        NOT NULL REFERENCES public.bookings(id) ON DELETE CASCADE,
  profile_id            uuid        NOT NULL REFERENCES public.staff_profiles(profile_id) ON DELETE CASCADE,
  job_type              text        NOT NULL CHECK (job_type IN ('cleaning', 'mechanical')),
  planned_at            timestamptz NOT NULL,
  is_trainee            boolean     NOT NULL DEFAULT false,
  status                text        NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'needs_reply', 'withdrawn', 'replaced')),
  reply_by              timestamptz,
  answered_at           timestamptz, -- when this person accepted an earlier time (ranks the places)
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT job_claims_reply CHECK ((status = 'needs_reply') = (reply_by IS NOT NULL))
);
-- One live claim per person per job.
CREATE UNIQUE INDEX job_claims_live_uidx ON public.job_claims (checklist_instance_id, profile_id)
  WHERE status IN ('active', 'needs_reply');
CREATE INDEX idx_job_claims_company_planned ON public.job_claims (company_id, planned_at);
CREATE INDEX idx_job_claims_booking ON public.job_claims (booking_id);
CREATE INDEX idx_job_claims_profile ON public.job_claims (profile_id);

ALTER TABLE public.job_claims ENABLE ROW LEVEL SECURITY;
CREATE POLICY job_claims_select ON public.job_claims
  FOR SELECT TO authenticated
  USING (company_id = (SELECT public.current_staff_company_id()));
REVOKE ALL ON public.job_claims FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.job_claims TO authenticated;

-- ── 3. Push types + one-person push ──────────────────────────────────────────
INSERT INTO public.notification_types (key, default_enabled, default_audience, sort_order) VALUES
  ('job_open',        true, ARRAY['cleaning','mechanical'], 200),
  ('job_time_beaten', true, ARRAY['cleaning','mechanical'], 210),
  ('job_unclaimed',   true, ARRAY['cleaning','managers'],   220),
  ('job_dropped',     true, ARRAY['admins','managers'],     230)
ON CONFLICT (key) DO NOTHING;

-- Internal: queue one push for one staff member (company switch, staff mute and a push subscription
-- are checked as in push_enqueue; the audience is not: the person is chosen by the caller).
CREATE FUNCTION public.push_enqueue_profile(
  p_company_id uuid,
  p_profile_id uuid,
  p_type       text,
  p_dedupe     text,
  p_payload    jsonb,
  p_not_before timestamptz DEFAULT NULL
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count integer;
BEGIN
  WITH cfg AS (
    SELECT COALESCE(s.enabled, t.default_enabled) AS enabled
    FROM public.notification_types t
    LEFT JOIN public.company_notification_settings s
           ON s.company_id = p_company_id AND s.notification_type = t.key
    WHERE t.key = p_type
  ),
  ins AS (
    INSERT INTO public.push_outbox (company_id, profile_id, notification_type, dedupe_key, payload, not_before)
    SELECT p_company_id, sp.profile_id, p_type, p_dedupe, p_payload, COALESCE(p_not_before, now())
    FROM cfg
    JOIN public.staff_profiles sp
      ON sp.profile_id = p_profile_id AND sp.company_id = p_company_id AND sp.active AND sp.auth_user_id IS NOT NULL
    WHERE cfg.enabled
      AND EXISTS (SELECT 1 FROM public.push_subscriptions ps WHERE ps.profile_id = sp.profile_id)
      AND NOT EXISTS (SELECT 1 FROM public.staff_notification_prefs p
                       WHERE p.profile_id = sp.profile_id AND p_type = ANY (p.muted_types))
    ON CONFLICT (profile_id, dedupe_key) DO NOTHING
    RETURNING 1
  )
  SELECT count(*) INTO v_count FROM ins;
  RETURN v_count;
END;
$$;
REVOKE ALL ON FUNCTION public.push_enqueue_profile(uuid, uuid, text, text, jsonb, timestamptz) FROM PUBLIC, anon, authenticated;

-- ── 4. Internal helpers ──────────────────────────────────────────────────────
-- The van's next pickup after this booking's return (the job's deadline), or NULL.
CREATE FUNCTION public.job_next_pickup(p_booking_id uuid)
RETURNS timestamptz
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT min(n.pickup_at)
  FROM public.bookings b
  JOIN public.bookings n
    ON n.company_id = b.company_id AND n.vehicle_id = b.vehicle_id AND n.id <> b.id
   AND n.status::text NOT IN ('cancelled', 'draft', 'completed')
   AND n.pickup_at >= b.return_at
  WHERE b.id = p_booking_id AND b.vehicle_id IS NOT NULL
$$;
REVOKE ALL ON FUNCTION public.job_next_pickup(uuid) FROM PUBLIC, anon, authenticated;

-- Settle one job: expired replies lose their place; more active people than places → those who only
-- accepted the new time give way first, the later original claimer before the earlier one (the
-- person who offered the job's time never answered, so always stays). Returns nothing.
CREATE FUNCTION public.job_settle(p_instance_id uuid)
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

-- The job's time: the earliest active (non-trainee) claim, or NULL.
CREATE FUNCTION public.job_time(p_instance_id uuid)
RETURNS timestamptz
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT min(planned_at) FROM public.job_claims
  WHERE checklist_instance_id = p_instance_id AND status = 'active' AND NOT is_trainee
$$;
REVOKE ALL ON FUNCTION public.job_time(uuid) FROM PUBLIC, anon, authenticated;

-- ── 5. claim_job ─────────────────────────────────────────────────────────────
CREATE FUNCTION public.claim_job(p_instance_id uuid, p_planned_at timestamptz)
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

-- ── 6. answer_job_time: accept the earlier time, or drop out ─────────────────
CREATE FUNCTION public.answer_job_time(p_claim_id uuid, p_accept boolean)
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

-- ── 7. withdraw_job_claim: own claim, or any claim of the company for managers ─
CREATE FUNCTION public.withdraw_job_claim(p_claim_id uuid)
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

-- ── 8. list_job_board: jobs whose return falls in [p_from, p_to) ─────────────
-- Cleaning jobs for cleaners, trainees and managers; mechanical jobs for mechanics and managers.
CREATE FUNCTION public.list_job_board(p_from timestamptz, p_to timestamptz)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me     public.staff_profiles%ROWTYPE;
  v_manage boolean;
  v_inst   record;
  v_out    jsonb := '[]'::jsonb;
BEGIN
  SELECT * INTO v_me FROM public.staff_profiles WHERE auth_user_id = auth.uid() AND active LIMIT 1;
  IF v_me.profile_id IS NULL THEN
    RETURN jsonb_build_object('error', 'not_staff');
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to <= p_from OR p_to - p_from > interval '120 days' THEN
    RETURN jsonb_build_object('error', 'invalid_range');
  END IF;
  v_manage := v_me.role = 'admin' OR COALESCE(v_me.can_manage, false);

  FOR v_inst IN
    SELECT ci.id, ci.checklist_type, ci.status, b.id AS booking_id, b.booking_number, b.return_at,
           v.name AS vehicle_name, v.registration_plate
    FROM public.checklist_instances ci
    JOIN public.bookings b ON b.id = ci.booking_id AND b.company_id = ci.company_id
    LEFT JOIN public.vehicles v ON v.id = b.vehicle_id
    WHERE ci.company_id = v_me.company_id
      AND ci.checklist_type IN ('cleaning', 'mechanical')
      AND ci.status <> 'completed'
      AND b.status::text NOT IN ('cancelled', 'draft')
      AND b.return_at >= p_from AND b.return_at < p_to
      AND (v_manage
           OR (ci.checklist_type = 'cleaning' AND (COALESCE(v_me.can_clean, false) OR v_me.is_trainee))
           OR (ci.checklist_type = 'mechanical' AND COALESCE(v_me.can_mechanical, false)))
    ORDER BY b.return_at
    LIMIT 300
  LOOP
    PERFORM public.job_settle(v_inst.id);
    v_out := v_out || jsonb_build_object(
      'instance_id', v_inst.id,
      'job_type', v_inst.checklist_type,
      'started', v_inst.status <> 'pending',
      'booking_id', v_inst.booking_id,
      'booking_number', v_inst.booking_number,
      'vehicle_name', v_inst.vehicle_name,
      'registration_plate', v_inst.registration_plate,
      'return_at', v_inst.return_at,
      'next_pickup_at', public.job_next_pickup(v_inst.booking_id),
      'job_time', public.job_time(v_inst.id),
      'places', CASE WHEN v_inst.checklist_type = 'mechanical' THEN 1 ELSE 2 END,
      'claims', COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
                 'id', jc.id, 'profile_id', jc.profile_id,
                 'name', COALESCE(NULLIF(btrim(sp.name), ''), sp.email),
                 'planned_at', jc.planned_at, 'status', jc.status, 'reply_by', jc.reply_by,
                 'is_trainee', jc.is_trainee, 'mine', jc.profile_id = v_me.profile_id)
               ORDER BY jc.is_trainee, jc.planned_at, jc.created_at)
        FROM public.job_claims jc
        JOIN public.staff_profiles sp ON sp.profile_id = jc.profile_id
        WHERE jc.checklist_instance_id = v_inst.id AND jc.status IN ('active', 'needs_reply')), '[]'::jsonb)
    );
  END LOOP;

  RETURN jsonb_build_object(
    'jobs', v_out,
    'me', jsonb_build_object('profile_id', v_me.profile_id, 'can_clean', COALESCE(v_me.can_clean, false),
                             'can_mechanical', COALESCE(v_me.can_mechanical, false), 'is_trainee', v_me.is_trainee,
                             'can_manage', v_manage),
    'now', COALESCE(public.get_company_now(v_me.company_id), now())
  );
END;
$$;
REVOKE ALL ON FUNCTION public.list_job_board(timestamptz, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_job_board(timestamptz, timestamptz) TO authenticated;

-- ── 9. Pushes when the van goes out: job open + "still unclaimed" 24 h before the next handover ─
CREATE FUNCTION public.push_jobs_on_rent()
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

DROP TRIGGER IF EXISTS trg_push_jobs_on_rent ON public.bookings;
CREATE TRIGGER trg_push_jobs_on_rent
  AFTER UPDATE OF status ON public.bookings
  FOR EACH ROW EXECUTE FUNCTION public.push_jobs_on_rent();

COMMIT;
