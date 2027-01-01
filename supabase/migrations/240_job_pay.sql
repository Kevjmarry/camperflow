-- 240: Cleaning pay (Kevin 2026-12-31). Builds on 239 (job_claims, My jobs).
--
--   1. staff_pay_rates: a manager sets each person's price per cleaning and per mechanical job
--      (trainees too). A separate table, not staff_profiles columns, so colleagues never see each
--      other's pay: a person reads only their own rate, managers read and change the company's.
--   2. job_claims.counted_at + job_pay_lines (the amount, readable only by managers and the person,
--      because every colleague can read job_claims): when a cleaning or mechanical checklist is completed, every
--      live claim (status active, trainees included) whose person ticked at least one item on it is
--      counted, with that person's rate at that moment (later rate changes never rewrite history).
--      No rate set yet: counted with pay_amount NULL, and the report uses the person's current rate.
--   3. staff_payouts: "Mark paid" records amount, date, period and note. CamperFlow never moves money.
--      Managers of the company read, add and delete; a person reads only their own.
--   4. list_job_pay(p_from, p_to, p_profile): per person counted jobs, owed, paid, still to pay for the
--      period, plus the all-time balance; managers see everyone in the company, others only themselves.
-- Company checked inside every SECURITY DEFINER function; all REVOKEd from PUBLIC and anon.
-- No backfill (no job has been counted yet).

BEGIN;

-- ── 0. Helper: is the caller an active manager (admin or can_manage) of this company? ─
CREATE FUNCTION public.job_pay_is_manager(p_company_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.staff_profiles sp
    WHERE sp.auth_user_id = auth.uid() AND sp.active AND sp.company_id = p_company_id
      AND (sp.role = 'admin' OR COALESCE(sp.can_manage, false))
  )
$$;
REVOKE ALL ON FUNCTION public.job_pay_is_manager(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.job_pay_is_manager(uuid) TO authenticated;

-- ── 1. staff_pay_rates ──────────────────────────────────────────────────────
CREATE TABLE public.staff_pay_rates (
  profile_id      uuid          PRIMARY KEY REFERENCES public.staff_profiles(profile_id) ON DELETE CASCADE,
  company_id      uuid          NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  per_cleaning    numeric(10,2) CHECK (per_cleaning IS NULL OR per_cleaning >= 0),
  per_mechanical  numeric(10,2) CHECK (per_mechanical IS NULL OR per_mechanical >= 0),
  updated_by      uuid          DEFAULT auth.uid(),
  updated_at      timestamptz   NOT NULL DEFAULT now()
);
CREATE INDEX idx_staff_pay_rates_company ON public.staff_pay_rates (company_id);

ALTER TABLE public.staff_pay_rates ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.staff_pay_rates FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.staff_pay_rates TO authenticated;

-- The profile must belong to the same company as the row.
CREATE POLICY staff_pay_rates_select ON public.staff_pay_rates
  FOR SELECT TO authenticated
  USING (public.job_pay_is_manager(company_id)
         OR EXISTS (SELECT 1 FROM public.staff_profiles sp
                     WHERE sp.profile_id = staff_pay_rates.profile_id AND sp.company_id = staff_pay_rates.company_id
                       AND sp.auth_user_id = auth.uid()));
CREATE POLICY staff_pay_rates_insert ON public.staff_pay_rates
  FOR INSERT TO authenticated
  WITH CHECK (public.job_pay_is_manager(company_id)
              AND EXISTS (SELECT 1 FROM public.staff_profiles sp
                           WHERE sp.profile_id = staff_pay_rates.profile_id AND sp.company_id = staff_pay_rates.company_id));
CREATE POLICY staff_pay_rates_update ON public.staff_pay_rates
  FOR UPDATE TO authenticated
  USING (public.job_pay_is_manager(company_id))
  WITH CHECK (public.job_pay_is_manager(company_id)
              AND EXISTS (SELECT 1 FROM public.staff_profiles sp
                           WHERE sp.profile_id = staff_pay_rates.profile_id AND sp.company_id = staff_pay_rates.company_id));
CREATE POLICY staff_pay_rates_delete ON public.staff_pay_rates
  FOR DELETE TO authenticated
  USING (public.job_pay_is_manager(company_id));

-- ── 2. Counted jobs on job_claims ────────────────────────────────────────────
ALTER TABLE public.job_claims
  ADD COLUMN IF NOT EXISTS counted_at timestamptz;
CREATE INDEX IF NOT EXISTS idx_job_claims_counted ON public.job_claims (company_id, counted_at) WHERE counted_at IS NOT NULL;

-- The amount of a counted job (the rate at that moment; NULL = no rate set then). Colleagues can read
-- job_claims, so pay lives here: managers of the company and the person only; written by the trigger.
CREATE TABLE public.job_pay_lines (
  claim_id    uuid          PRIMARY KEY REFERENCES public.job_claims(id) ON DELETE CASCADE,
  company_id  uuid          NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  profile_id  uuid          NOT NULL REFERENCES public.staff_profiles(profile_id) ON DELETE CASCADE,
  pay_amount  numeric(10,2),
  created_at  timestamptz   NOT NULL DEFAULT now()
);
CREATE INDEX idx_job_pay_lines_company_profile ON public.job_pay_lines (company_id, profile_id);
ALTER TABLE public.job_pay_lines ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.job_pay_lines FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.job_pay_lines TO authenticated;
CREATE POLICY job_pay_lines_select ON public.job_pay_lines
  FOR SELECT TO authenticated
  USING (public.job_pay_is_manager(company_id)
         OR EXISTS (SELECT 1 FROM public.staff_profiles sp
                     WHERE sp.profile_id = job_pay_lines.profile_id AND sp.company_id = job_pay_lines.company_id
                       AND sp.auth_user_id = auth.uid()));

CREATE FUNCTION public.job_pay_count_on_complete()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.status = 'completed' AND OLD.status IS DISTINCT FROM 'completed'
     AND NEW.checklist_type IN ('cleaning', 'mechanical') THEN
    WITH counted AS (
    UPDATE public.job_claims jc
       SET counted_at = now(),
           updated_at = now()
     WHERE jc.checklist_instance_id = NEW.id
       AND jc.company_id = NEW.company_id
       AND jc.status = 'active'
       AND jc.counted_at IS NULL
       AND EXISTS (
         SELECT 1 FROM public.checklist_instance_items it
         JOIN public.staff_profiles sp ON sp.profile_id = jc.profile_id
         WHERE it.instance_id = NEW.id AND it.checked
           AND it.checked_by IS NOT NULL AND it.checked_by IN (sp.auth_user_id, sp.profile_id))
    RETURNING jc.id, jc.company_id, jc.profile_id, jc.job_type
    )
    INSERT INTO public.job_pay_lines (claim_id, company_id, profile_id, pay_amount)
    SELECT c.id, c.company_id, c.profile_id,
           (SELECT CASE WHEN c.job_type = 'mechanical' THEN r.per_mechanical ELSE r.per_cleaning END
              FROM public.staff_pay_rates r
             WHERE r.profile_id = c.profile_id AND r.company_id = c.company_id)
    FROM counted c
    ON CONFLICT (claim_id) DO NOTHING;
  END IF;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  -- Counting pay must never block finishing a checklist.
  RAISE WARNING 'job_pay_count_on_complete failed: %', SQLERRM;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.job_pay_count_on_complete() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_job_pay_count_on_complete ON public.checklist_instances;
CREATE TRIGGER trg_job_pay_count_on_complete
  AFTER UPDATE OF status ON public.checklist_instances
  FOR EACH ROW EXECUTE FUNCTION public.job_pay_count_on_complete();

-- ── 3. staff_payouts ─────────────────────────────────────────────────────────
CREATE TABLE public.staff_payouts (
  id           uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id   uuid          NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  profile_id   uuid          NOT NULL REFERENCES public.staff_profiles(profile_id) ON DELETE CASCADE,
  amount       numeric(10,2) NOT NULL CHECK (amount > 0),
  paid_on      date          NOT NULL,
  period_from  date          NOT NULL,
  period_to    date          NOT NULL,
  note         text          CHECK (note IS NULL OR length(note) <= 500),
  created_by   uuid          DEFAULT auth.uid(),
  created_at   timestamptz   NOT NULL DEFAULT now(),
  CONSTRAINT staff_payouts_period CHECK (period_to >= period_from)
);
CREATE INDEX idx_staff_payouts_company_profile ON public.staff_payouts (company_id, profile_id, period_from);

ALTER TABLE public.staff_payouts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.staff_payouts FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON public.staff_payouts TO authenticated;

CREATE POLICY staff_payouts_select ON public.staff_payouts
  FOR SELECT TO authenticated
  USING (public.job_pay_is_manager(company_id)
         OR EXISTS (SELECT 1 FROM public.staff_profiles sp
                     WHERE sp.profile_id = staff_payouts.profile_id AND sp.company_id = staff_payouts.company_id
                       AND sp.auth_user_id = auth.uid()));
CREATE POLICY staff_payouts_insert ON public.staff_payouts
  FOR INSERT TO authenticated
  WITH CHECK (public.job_pay_is_manager(company_id)
              AND EXISTS (SELECT 1 FROM public.staff_profiles sp
                           WHERE sp.profile_id = staff_payouts.profile_id AND sp.company_id = staff_payouts.company_id));
CREATE POLICY staff_payouts_delete ON public.staff_payouts
  FOR DELETE TO authenticated
  USING (public.job_pay_is_manager(company_id));

-- ── 4. list_job_pay ──────────────────────────────────────────────────────────
-- A job belongs to the period of its company-local completion day; a payout to the period when its
-- own period lies inside the report period. balance = everything owed ever − everything paid ever.
CREATE FUNCTION public.list_job_pay(p_from date, p_to date, p_profile uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me      public.staff_profiles%ROWTYPE;
  v_manage  boolean;
  v_tz      text;
  v_rows    jsonb;
  v_jobs    jsonb;
  v_detail  uuid;
BEGIN
  SELECT * INTO v_me FROM public.staff_profiles WHERE auth_user_id = auth.uid() AND active LIMIT 1;
  IF v_me.profile_id IS NULL THEN
    RETURN jsonb_build_object('error', 'not_staff');
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from > 400 THEN
    RETURN jsonb_build_object('error', 'invalid_range');
  END IF;
  v_manage := v_me.role = 'admin' OR COALESCE(v_me.can_manage, false);
  IF NOT v_manage AND p_profile IS NOT NULL AND p_profile <> v_me.profile_id THEN
    RETURN jsonb_build_object('error', 'not_allowed');
  END IF;
  v_tz := COALESCE(public.company_tz(v_me.company_id), 'UTC');
  -- Job list: the chosen person (managers), or yourself.
  v_detail := CASE WHEN v_manage THEN p_profile ELSE v_me.profile_id END;

  WITH people AS (
    SELECT sp.profile_id, COALESCE(NULLIF(btrim(sp.name), ''), sp.email) AS name, sp.is_trainee, sp.active,
           r.per_cleaning, r.per_mechanical
    FROM public.staff_profiles sp
    LEFT JOIN public.staff_pay_rates r ON r.profile_id = sp.profile_id AND r.company_id = sp.company_id
    WHERE sp.company_id = v_me.company_id
      AND (v_manage OR sp.profile_id = v_me.profile_id)
  ),
  jobs AS (
    SELECT jc.profile_id, jc.job_type,
           (jc.counted_at AT TIME ZONE v_tz)::date AS day,
           COALESCE(pl.pay_amount, CASE WHEN jc.job_type = 'mechanical' THEN p.per_mechanical ELSE p.per_cleaning END, 0) AS amount
    FROM public.job_claims jc
    JOIN people p ON p.profile_id = jc.profile_id
    LEFT JOIN public.job_pay_lines pl ON pl.claim_id = jc.id
    WHERE jc.company_id = v_me.company_id AND jc.counted_at IS NOT NULL
  ),
  pays AS (
    SELECT po.profile_id, po.amount, po.period_from, po.period_to
    FROM public.staff_payouts po
    JOIN people p ON p.profile_id = po.profile_id
    WHERE po.company_id = v_me.company_id
  ),
  per AS (
    SELECT p.profile_id, p.name, p.is_trainee, p.active, p.per_cleaning, p.per_mechanical,
           (SELECT count(*) FROM jobs j WHERE j.profile_id = p.profile_id AND j.job_type = 'cleaning' AND j.day BETWEEN p_from AND p_to) AS cleanings,
           (SELECT count(*) FROM jobs j WHERE j.profile_id = p.profile_id AND j.job_type = 'mechanical' AND j.day BETWEEN p_from AND p_to) AS mechanical,
           (SELECT COALESCE(sum(j.amount), 0) FROM jobs j WHERE j.profile_id = p.profile_id AND j.day BETWEEN p_from AND p_to) AS owed,
           (SELECT COALESCE(sum(x.amount), 0) FROM pays x WHERE x.profile_id = p.profile_id AND x.period_from >= p_from AND x.period_to <= p_to) AS paid,
           (SELECT COALESCE(sum(j.amount), 0) FROM jobs j WHERE j.profile_id = p.profile_id)
             - (SELECT COALESCE(sum(x.amount), 0) FROM pays x WHERE x.profile_id = p.profile_id) AS balance,
           (SELECT count(*) FROM jobs j WHERE j.profile_id = p.profile_id) AS jobs_ever
    FROM people p
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'profile_id', profile_id, 'name', name, 'is_trainee', is_trainee, 'active', active,
           'per_cleaning', per_cleaning, 'per_mechanical', per_mechanical,
           'cleanings', cleanings, 'mechanical', mechanical,
           'owed', owed, 'paid', paid, 'left', owed - paid, 'balance', balance,
           'mine', profile_id = v_me.profile_id)
         ORDER BY (cleanings + mechanical) DESC, name), '[]'::jsonb)
    INTO v_rows
  FROM per
  -- Managers: people with pay set, jobs, or a balance; never a long list of office staff with nothing.
  WHERE profile_id = v_me.profile_id OR per_cleaning IS NOT NULL OR per_mechanical IS NOT NULL
     OR jobs_ever > 0 OR balance <> 0;

  IF v_detail IS NOT NULL THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
             'claim_id', jc.id, 'job_type', jc.job_type, 'booking_id', jc.booking_id,
             'booking_number', b.booking_number, 'vehicle_name', v.name,
             'counted_at', jc.counted_at, 'is_trainee', jc.is_trainee,
             'amount', COALESCE(pl.pay_amount, CASE WHEN jc.job_type = 'mechanical' THEN r.per_mechanical ELSE r.per_cleaning END, 0),
             'rate_missing', pl.pay_amount IS NULL)
           ORDER BY jc.counted_at DESC), '[]'::jsonb)
      INTO v_jobs
    FROM public.job_claims jc
    LEFT JOIN public.bookings b ON b.id = jc.booking_id AND b.company_id = jc.company_id
    LEFT JOIN public.vehicles v ON v.id = b.vehicle_id
    LEFT JOIN public.staff_pay_rates r ON r.profile_id = jc.profile_id AND r.company_id = jc.company_id
    LEFT JOIN public.job_pay_lines pl ON pl.claim_id = jc.id
    WHERE jc.company_id = v_me.company_id AND jc.profile_id = v_detail AND jc.counted_at IS NOT NULL
      AND (jc.counted_at AT TIME ZONE v_tz)::date BETWEEN p_from AND p_to;
  END IF;

  RETURN jsonb_build_object(
    'rows', v_rows,
    'jobs', COALESCE(v_jobs, '[]'::jsonb),
    'detail_profile', v_detail,
    'can_manage', v_manage,
    'currency', (SELECT COALESCE(cs.booking_currency, 'EUR') FROM public.company_settings cs WHERE cs.id = v_me.company_id)
  );
END;
$$;
REVOKE ALL ON FUNCTION public.list_job_pay(date, date, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_job_pay(date, date, uuid) TO authenticated;

COMMIT;
