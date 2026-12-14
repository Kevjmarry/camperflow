-- 177: Staff availability (time off), approved by Kevin 2026-12-14, all plans.
--
-- Staff block days or part days when they can't work; managers see the whole team.
--   1. company_settings.staff_time_off_approval (default off): on → new blocks wait for a manager;
--      off → they apply at once and managers just see them.
--   2. staff_unavailability: one row per block, always scoped to a company. Staff read their own
--      rows, managers (admin or can_manage) read the company's and may delete them. No other direct
--      writes: only the functions below add or change rows.
--   3. request_time_off / cancel_time_off / decide_time_off (logged-in staff only, company checked
--      inside; never anon).
--   4. Push 'staff_time_off' to admins/managers when a block waits for approval.
-- Job types reuse the existing staff_profiles.can_clean / can_mechanical flags. No service-role key.

BEGIN;

ALTER TABLE public.company_settings
  ADD COLUMN staff_time_off_approval boolean NOT NULL DEFAULT false;

CREATE TABLE public.staff_unavailability (
  id             uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id     uuid        NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  profile_id     uuid        NOT NULL REFERENCES public.staff_profiles(profile_id) ON DELETE CASCADE,
  start_date     date        NOT NULL,
  end_date       date        NOT NULL,
  part           text        NOT NULL DEFAULT 'full' CHECK (part IN ('full', 'morning', 'afternoon', 'hours')),
  start_time     time,
  end_time       time,
  note           text        CHECK (note IS NULL OR char_length(note) <= 200),
  status         text        NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'declined', 'cancelled')),
  decided_by     uuid        REFERENCES public.staff_profiles(profile_id) ON DELETE SET NULL,
  decided_at     timestamptz,
  decline_reason text        CHECK (decline_reason IS NULL OR char_length(decline_reason) <= 200),
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT staff_unavailability_dates CHECK (end_date >= start_date AND end_date - start_date <= 366),
  CONSTRAINT staff_unavailability_hours CHECK (
    (part = 'hours' AND start_time IS NOT NULL AND end_time IS NOT NULL AND end_time > start_time)
    OR (part <> 'hours' AND start_time IS NULL AND end_time IS NULL))
);
CREATE INDEX idx_staff_unavailability_company_dates ON public.staff_unavailability (company_id, start_date, end_date);
CREATE INDEX idx_staff_unavailability_profile ON public.staff_unavailability (profile_id);
CREATE INDEX idx_staff_unavailability_decided_by ON public.staff_unavailability (decided_by);

ALTER TABLE public.staff_unavailability ENABLE ROW LEVEL SECURITY;
CREATE POLICY staff_unavailability_select ON public.staff_unavailability
  FOR SELECT TO authenticated
  USING (
    company_id = (SELECT public.current_staff_company_id())
    AND (profile_id = (SELECT public.current_staff_profile_id()) OR (SELECT public.current_staff_can_manage()))
  );
-- Managers may remove a block of their own company (a mistake); everything else goes through the functions.
CREATE POLICY staff_unavailability_delete ON public.staff_unavailability
  FOR DELETE TO authenticated
  USING (company_id = (SELECT public.current_staff_company_id()) AND (SELECT public.current_staff_can_manage()));
REVOKE ALL ON public.staff_unavailability FROM PUBLIC, anon;
GRANT SELECT, DELETE ON public.staff_unavailability TO authenticated;

-- Push type for managers (company settings and staff mutes apply as for every type).
INSERT INTO public.notification_types (key, default_enabled, default_audience, sort_order)
VALUES ('staff_time_off', true, ARRAY['admins','managers'], 190)
ON CONFLICT (key) DO NOTHING;

-- Staff: block time for themselves. Pending when the company wants approval, else approved.
CREATE FUNCTION public.request_time_off(
  p_start date, p_end date, p_part text DEFAULT 'full',
  p_start_time time DEFAULT NULL, p_end_time time DEFAULT NULL, p_note text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me      public.staff_profiles%ROWTYPE;
  v_status  text;
  v_id      uuid;
  v_note    text := NULLIF(btrim(COALESCE(p_note, '')), '');
BEGIN
  SELECT * INTO v_me FROM public.staff_profiles WHERE auth_user_id = auth.uid() AND active LIMIT 1;
  IF v_me.profile_id IS NULL THEN
    RETURN jsonb_build_object('error', 'not_staff');
  END IF;
  IF p_start IS NULL OR p_end IS NULL OR p_end < p_start OR p_end - p_start > 366 OR p_end < current_date THEN
    RETURN jsonb_build_object('error', 'invalid_dates');
  END IF;
  IF p_part IS NULL OR p_part NOT IN ('full', 'morning', 'afternoon', 'hours')
     OR (p_part = 'hours' AND (p_start_time IS NULL OR p_end_time IS NULL OR p_end_time <= p_start_time)) THEN
    RETURN jsonb_build_object('error', 'invalid_time');
  END IF;
  IF v_note IS NOT NULL AND char_length(v_note) > 200 THEN
    RETURN jsonb_build_object('error', 'note_too_long');
  END IF;

  SELECT CASE WHEN cs.staff_time_off_approval THEN 'pending' ELSE 'approved' END INTO v_status
    FROM public.company_settings cs WHERE cs.id = v_me.company_id;
  v_status := COALESCE(v_status, 'approved');

  INSERT INTO public.staff_unavailability (company_id, profile_id, start_date, end_date, part, start_time, end_time, note, status)
  VALUES (v_me.company_id, v_me.profile_id, p_start, p_end, p_part,
          CASE WHEN p_part = 'hours' THEN p_start_time END, CASE WHEN p_part = 'hours' THEN p_end_time END,
          v_note, v_status)
  RETURNING id INTO v_id;

  IF v_status = 'pending' THEN
    BEGIN
      IF public.push_enqueue(
           v_me.company_id, 'staff_time_off', 'staff_time_off:' || v_id,
           jsonb_build_object('guest_name', COALESCE(NULLIF(btrim(v_me.name), ''), v_me.email),
                              'pickup_date', p_start, 'return_date', p_end, 'path', '/staff/availability'),
           NULL, v_me.profile_id) > 0 THEN
        PERFORM public.push_wake_delivery();
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'request_time_off push failed: %', SQLERRM;
    END;
  END IF;

  RETURN jsonb_build_object('id', v_id, 'status', v_status);
END;
$$;
REVOKE ALL ON FUNCTION public.request_time_off(date, date, text, time, time, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.request_time_off(date, date, text, time, time, text) TO authenticated;

-- Staff cancel their own block (pending or approved, not yet over); managers may cancel any in the company.
CREATE FUNCTION public.cancel_time_off(p_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me  public.staff_profiles%ROWTYPE;
  v_row public.staff_unavailability%ROWTYPE;
BEGIN
  SELECT * INTO v_me FROM public.staff_profiles WHERE auth_user_id = auth.uid() AND active LIMIT 1;
  IF v_me.profile_id IS NULL THEN
    RETURN jsonb_build_object('error', 'not_staff');
  END IF;
  SELECT * INTO v_row FROM public.staff_unavailability
   WHERE id = p_id AND company_id = v_me.company_id FOR UPDATE;
  IF v_row.id IS NULL THEN
    RETURN jsonb_build_object('error', 'not_found');
  END IF;
  IF v_row.profile_id <> v_me.profile_id AND NOT (v_me.role = 'admin' OR v_me.can_manage) THEN
    RETURN jsonb_build_object('error', 'not_allowed');
  END IF;
  IF v_row.status NOT IN ('pending', 'approved') OR v_row.end_date < current_date THEN
    RETURN jsonb_build_object('error', 'not_cancellable');
  END IF;
  UPDATE public.staff_unavailability SET status = 'cancelled' WHERE id = v_row.id;
  RETURN jsonb_build_object('ok', true);
END;
$$;
REVOKE ALL ON FUNCTION public.cancel_time_off(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_time_off(uuid) TO authenticated;

-- Managers approve or decline a waiting block of their own company.
CREATE FUNCTION public.decide_time_off(p_id uuid, p_approve boolean, p_reason text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me     public.staff_profiles%ROWTYPE;
  v_reason text := NULLIF(btrim(COALESCE(p_reason, '')), '');
  v_n      integer;
BEGIN
  SELECT * INTO v_me FROM public.staff_profiles WHERE auth_user_id = auth.uid() AND active LIMIT 1;
  IF v_me.profile_id IS NULL OR NOT (v_me.role = 'admin' OR v_me.can_manage) THEN
    RETURN jsonb_build_object('error', 'not_allowed');
  END IF;
  IF p_approve IS NULL OR (v_reason IS NOT NULL AND char_length(v_reason) > 200) THEN
    RETURN jsonb_build_object('error', 'invalid_input');
  END IF;
  UPDATE public.staff_unavailability
     SET status = CASE WHEN p_approve THEN 'approved' ELSE 'declined' END,
         decided_by = v_me.profile_id, decided_at = now(),
         decline_reason = CASE WHEN p_approve THEN NULL ELSE v_reason END
   WHERE id = p_id AND company_id = v_me.company_id AND status = 'pending';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 0 THEN
    RETURN jsonb_build_object('error', 'not_pending');
  END IF;
  RETURN jsonb_build_object('ok', true);
END;
$$;
REVOKE ALL ON FUNCTION public.decide_time_off(uuid, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.decide_time_off(uuid, boolean, text) TO authenticated;

COMMIT;
