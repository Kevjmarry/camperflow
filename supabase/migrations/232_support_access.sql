-- Migration 232: Support access ("Let CamperFlow set up my account")
--
-- A company admin can let CamperFlow support into the account for 7 days (extendable; off = at
-- once). CamperFlow support people (a list Kevin keeps by SQL) open such a company from the Support
-- page and work inside it as a "CamperFlow support · <name>" staff member.
--
-- One login still belongs to one staff row (staff_profiles.auth_user_id stays UNIQUE, so the ~66
-- "who am I" lookups in the app need no change). Each support person has a home staff row in the
-- "CamperFlow Support" company. Open moves the login onto that person's support row in the customer
-- company (created on first open); Leave moves it back home. The support row stays (inactive) so
-- the customer's history keeps the support name.
--
-- 1. support_agents: who is CamperFlow support (no policies: only the functions below read it).
-- 2. company_support_access: the customer's consent and until when; company staff can read theirs.
-- 3. staff_profiles.is_support + support_agent_id: marks support rows. A guard trigger stops anyone
--    signed in from creating or changing support rows, stops customers editing or deleting them,
--    and stops support people adding, changing or removing the company's staff.
-- 4. support_access_log: every grant, extend, revoke, expiry, open and leave; managers read theirs.
-- 5. Functions: support_status, support_list_companies, support_open, support_leave (support
--    people only), set_support_access (the company's own admins, not support), and
--    expire_support_access (nightly cron only). All SECURITY DEFINER, revoked from PUBLIC and anon,
--    each checks the caller inside.
-- 6. staff_profiles_lock_guard (115): lets only the switch functions above move a login (they set
--    cf.support_switch and run as the function owner, never as 'authenticated').
-- 7. export_company_files (168): support rows can't export the company's files.
-- 8. Nightly job 'expire-support-access' (outside the transaction).
--
-- Support can't use billing, Stripe, account export or staff invites: blocked here (export, staff
-- rows) and in the app's API routes. No service-role key.
-- Rollback: supabase/rollback/232_rollback.sql

BEGIN;

-- ── 1. support_agents ────────────────────────────────────────────────────────
CREATE TABLE public.support_agents (
  auth_user_id    uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  home_profile_id uuid NOT NULL UNIQUE REFERENCES public.staff_profiles(profile_id) ON DELETE CASCADE,
  display_name    text NOT NULL CHECK (char_length(btrim(display_name)) BETWEEN 1 AND 60),
  active          boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.support_agents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.support_agents FROM anon, authenticated;

-- ── 2. company_support_access ────────────────────────────────────────────────
CREATE TABLE public.company_support_access (
  company_id uuid PRIMARY KEY REFERENCES public.companies(id) ON DELETE CASCADE,
  until      timestamptz NOT NULL,
  granted_by uuid REFERENCES public.staff_profiles(profile_id) ON DELETE SET NULL,
  granted_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.company_support_access ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.company_support_access FROM anon, authenticated;
GRANT SELECT ON public.company_support_access TO authenticated;
CREATE POLICY "Staff read own company support access"
  ON public.company_support_access FOR SELECT TO authenticated
  USING (company_id = (SELECT public.current_staff_company_id()));

-- ── 3. staff_profiles: support rows ──────────────────────────────────────────
ALTER TABLE public.staff_profiles
  ADD COLUMN is_support boolean NOT NULL DEFAULT false,
  ADD COLUMN support_agent_id uuid REFERENCES auth.users(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX staff_profiles_support_agent_company
  ON public.staff_profiles (company_id, support_agent_id) WHERE support_agent_id IS NOT NULL;

CREATE FUNCTION public.staff_profiles_support_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  -- No signed-in user = service role, SQL editor, cron or migrations.
  IF auth.uid() IS NULL THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  -- The support switch functions (SECURITY DEFINER, so never running as 'authenticated').
  IF current_setting('cf.support_switch', true) = 'on' AND current_user <> 'authenticated' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  IF TG_OP = 'INSERT' AND (NEW.is_support OR NEW.support_agent_id IS NOT NULL) THEN
    RAISE EXCEPTION 'support_rows_locked: only CamperFlow can create support staff' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.is_support IS DISTINCT FROM OLD.is_support
                           OR NEW.support_agent_id IS DISTINCT FROM OLD.support_agent_id) THEN
    RAISE EXCEPTION 'support_rows_locked: support marks cannot be changed' USING ERRCODE = '42501';
  END IF;

  -- Support people can't add, change or remove the company's staff (their own row's name etc. only).
  IF EXISTS (SELECT 1 FROM public.staff_profiles me WHERE me.auth_user_id = auth.uid() AND me.is_support) THEN
    IF TG_OP <> 'UPDATE' OR OLD.auth_user_id IS DISTINCT FROM auth.uid() THEN
      RAISE EXCEPTION 'support_cannot_manage_staff' USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Customers can't change or delete a support row.
  IF TG_OP IN ('UPDATE', 'DELETE') AND OLD.is_support AND OLD.auth_user_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'support_rows_locked: support staff are managed by CamperFlow' USING ERRCODE = '42501';
  END IF;

  RETURN COALESCE(NEW, OLD);
END $$;
REVOKE ALL ON FUNCTION public.staff_profiles_support_guard() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER staff_profiles_support_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.staff_profiles
  FOR EACH ROW EXECUTE FUNCTION public.staff_profiles_support_guard();

-- ── 4. support_access_log ────────────────────────────────────────────────────
CREATE TABLE public.support_access_log (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id    uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  action        text NOT NULL CHECK (action IN ('grant', 'extend', 'revoke', 'expire', 'open', 'leave')),
  agent_user_id uuid,
  agent_name    text,
  by_profile_id uuid REFERENCES public.staff_profiles(profile_id) ON DELETE SET NULL,
  until         timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX support_access_log_company ON public.support_access_log (company_id, created_at DESC);
ALTER TABLE public.support_access_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.support_access_log FROM anon, authenticated;
GRANT SELECT ON public.support_access_log TO authenticated;
CREATE POLICY "Managers read own company support log"
  ON public.support_access_log FOR SELECT TO authenticated
  USING (company_id = (SELECT public.current_staff_company_id()) AND (SELECT public.current_staff_can_manage()));

-- ── 5. Functions ─────────────────────────────────────────────────────────────

-- Moves a support person's login back to their home row (internal).
CREATE FUNCTION public.support_send_home(p_uid uuid, p_action text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  a public.support_agents%ROWTYPE;
  v_company uuid;
BEGIN
  SELECT * INTO a FROM public.support_agents WHERE auth_user_id = p_uid;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT company_id INTO v_company FROM public.staff_profiles WHERE auth_user_id = p_uid AND is_support;
  IF v_company IS NULL THEN RETURN; END IF;  -- already home

  PERFORM set_config('cf.support_switch', 'on', true);
  UPDATE public.staff_profiles SET auth_user_id = NULL, active = false WHERE auth_user_id = p_uid;
  UPDATE public.staff_profiles SET auth_user_id = p_uid WHERE profile_id = a.home_profile_id;
  PERFORM set_config('cf.support_switch', 'off', true);

  INSERT INTO public.support_access_log (company_id, action, agent_user_id, agent_name)
  VALUES (v_company, p_action, p_uid, a.display_name);
END $$;
REVOKE ALL ON FUNCTION public.support_send_home(uuid, text) FROM PUBLIC, anon, authenticated;

-- Who am I as support? {is_agent:false} for everyone else.
CREATE FUNCTION public.support_status()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  a public.support_agents%ROWTYPE;
  v_row record;
BEGIN
  SELECT * INTO a FROM public.support_agents WHERE auth_user_id = auth.uid() AND active;
  IF NOT FOUND THEN RETURN jsonb_build_object('is_agent', false); END IF;
  SELECT sp.company_id, sp.is_support, c.name INTO v_row
    FROM public.staff_profiles sp JOIN public.companies c ON c.id = sp.company_id
   WHERE sp.auth_user_id = auth.uid();
  RETURN jsonb_build_object(
    'is_agent', true,
    'display_name', a.display_name,
    'in_company_id', CASE WHEN v_row.is_support THEN v_row.company_id END,
    'in_company_name', CASE WHEN v_row.is_support THEN v_row.name END);
END $$;
REVOKE ALL ON FUNCTION public.support_status() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.support_status() TO authenticated;

-- Companies that let support in right now (support people only), with how far their setup is:
-- setup_done of setup_total checks (company details, vans, van photos, prices, seasons, priced
-- extras, pickup and return times, deposit, bank account, T&C, guest contact, sites), the same
-- things the onboarding call checklist asks about.
CREATE FUNCTION public.support_list_companies()
RETURNS TABLE (company_id uuid, name text, until timestamptz, created_at timestamptz, setup_done integer, setup_total integer)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.support_agents WHERE auth_user_id = auth.uid() AND active) THEN
    RAISE EXCEPTION 'not_support_agent' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    SELECT c.id, c.name::text, s.until, c.created_at,
      ( (nullif(btrim(c.name), '') IS NOT NULL AND nullif(btrim(c.address), '') IS NOT NULL AND nullif(btrim(c.email), '') IS NOT NULL)::int
      + EXISTS (SELECT 1 FROM public.vehicles v WHERE v.company_id = c.id AND v.lifecycle_status = 'active')::int
      + (EXISTS (SELECT 1 FROM public.vehicles v WHERE v.company_id = c.id AND v.lifecycle_status = 'active')
         AND NOT EXISTS (SELECT 1 FROM public.vehicles v WHERE v.company_id = c.id AND v.lifecycle_status = 'active'
                           AND nullif(btrim(v.photo_url), '') IS NULL))::int
      + (EXISTS (SELECT 1 FROM public.vehicles v WHERE v.company_id = c.id AND v.lifecycle_status = 'active')
         AND NOT EXISTS (SELECT 1 FROM public.vehicles v WHERE v.company_id = c.id AND v.lifecycle_status = 'active'
                           AND NOT EXISTS (SELECT 1 FROM public.vehicle_rates r
                                            WHERE r.company_id = c.id AND r.vehicle_id = v.id AND r.season_id IS NULL)))::int
      + EXISTS (SELECT 1 FROM public.rate_seasons rs WHERE rs.company_id = c.id)::int
      + EXISTS (SELECT 1 FROM public.booking_charges b WHERE b.company_id = c.id AND b.active
                  AND b.kind IN ('fee', 'extra') AND b.amount > 0)::int
      + (nullif(cs.pickup_time::text, '') IS NOT NULL AND nullif(cs.dropoff_time::text, '') IS NOT NULL)::int
      + (cs.deposit_method = 'none' OR coalesce(cs.deposit_amount, 0) > 0)::int
      + (nullif(btrim(cs.payment_iban), '') IS NOT NULL)::int
      + EXISTS (SELECT 1 FROM public.legal_documents d WHERE d.company_id = c.id AND d.kind = 'terms' AND d.retired_at IS NULL)::int
      + (nullif(btrim(cs.contact_phone), '') IS NOT NULL OR nullif(btrim(cs.contact_whatsapp), '') IS NOT NULL)::int
      + EXISTS (SELECT 1 FROM public.company_locations l WHERE l.company_id = c.id)::int
      )::integer,
      12
      FROM public.company_support_access s
      JOIN public.companies c ON c.id = s.company_id
      LEFT JOIN public.company_settings cs ON cs.id = c.id
     WHERE s.until > now()
     ORDER BY s.until;
END $$;
REVOKE ALL ON FUNCTION public.support_list_companies() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.support_list_companies() TO authenticated;

-- Open a company that let support in (support people only).
CREATE FUNCTION public.support_open(p_company_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  a public.support_agents%ROWTYPE;
  v_pid uuid;
  v_email text;
BEGIN
  SELECT * INTO a FROM public.support_agents WHERE auth_user_id = v_uid AND active;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_support_agent' USING ERRCODE = '42501'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.company_support_access WHERE company_id = p_company_id AND until > now()) THEN
    RAISE EXCEPTION 'no_support_access' USING ERRCODE = '42501';
  END IF;

  -- Leave wherever the login is now (home row, or another company's support row).
  IF EXISTS (SELECT 1 FROM public.staff_profiles WHERE auth_user_id = v_uid AND is_support) THEN
    PERFORM public.support_send_home(v_uid, 'leave');
  END IF;

  PERFORM set_config('cf.support_switch', 'on', true);
  UPDATE public.staff_profiles SET auth_user_id = NULL WHERE auth_user_id = v_uid;

  SELECT profile_id INTO v_pid FROM public.staff_profiles
   WHERE company_id = p_company_id AND support_agent_id = v_uid;
  IF v_pid IS NULL THEN
    SELECT email INTO v_email FROM auth.users WHERE id = v_uid;
    INSERT INTO public.staff_profiles
      (company_id, name, first_name, last_name, email, role, can_manage, can_clean, can_mechanical,
       active, is_support, support_agent_id, auth_user_id)
    VALUES
      (p_company_id, 'CamperFlow support · ' || a.display_name, 'CamperFlow support', a.display_name,
       COALESCE(v_email, 'support@camperflow.io'), 'admin', true, false, false,
       true, true, v_uid, v_uid)
    RETURNING profile_id INTO v_pid;
  ELSE
    UPDATE public.staff_profiles SET auth_user_id = v_uid, active = true WHERE profile_id = v_pid;
  END IF;
  PERFORM set_config('cf.support_switch', 'off', true);

  INSERT INTO public.support_access_log (company_id, action, agent_user_id, agent_name)
  VALUES (p_company_id, 'open', v_uid, a.display_name);
  RETURN jsonb_build_object('ok', true, 'company_id', p_company_id, 'profile_id', v_pid);
END $$;
REVOKE ALL ON FUNCTION public.support_open(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.support_open(uuid) TO authenticated;

-- Back to the CamperFlow Support company (support people only).
CREATE FUNCTION public.support_leave()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.support_agents WHERE auth_user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not_support_agent' USING ERRCODE = '42501';
  END IF;
  PERFORM public.support_send_home(auth.uid(), 'leave');
  RETURN jsonb_build_object('ok', true);
END $$;
REVOKE ALL ON FUNCTION public.support_leave() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.support_leave() TO authenticated;

-- The company's own admin turns support access on (7 days from now) or off (p_days = 0).
CREATE FUNCTION public.set_support_access(p_days integer)
RETURNS timestamptz
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me record;
  v_until timestamptz;
  v_had boolean;
  r record;
BEGIN
  SELECT profile_id, company_id INTO v_me FROM public.staff_profiles
   WHERE auth_user_id = auth.uid() AND active AND role = 'admin' AND NOT is_support;
  IF v_me.company_id IS NULL THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501'; END IF;
  IF p_days NOT IN (0, 7) THEN RAISE EXCEPTION 'invalid_days' USING ERRCODE = '22023'; END IF;

  IF p_days = 0 THEN
    DELETE FROM public.company_support_access WHERE company_id = v_me.company_id;
    FOR r IN SELECT auth_user_id FROM public.staff_profiles
              WHERE company_id = v_me.company_id AND is_support AND auth_user_id IS NOT NULL LOOP
      PERFORM public.support_send_home(r.auth_user_id, 'leave');
    END LOOP;
    INSERT INTO public.support_access_log (company_id, action, by_profile_id)
    VALUES (v_me.company_id, 'revoke', v_me.profile_id);
    RETURN NULL;
  END IF;

  v_had := EXISTS (SELECT 1 FROM public.company_support_access WHERE company_id = v_me.company_id AND until > now());
  v_until := now() + make_interval(days => p_days);
  INSERT INTO public.company_support_access (company_id, until, granted_by, granted_at)
  VALUES (v_me.company_id, v_until, v_me.profile_id, now())
  ON CONFLICT (company_id) DO UPDATE SET until = EXCLUDED.until, granted_by = EXCLUDED.granted_by, granted_at = now();
  INSERT INTO public.support_access_log (company_id, action, by_profile_id, until)
  VALUES (v_me.company_id, CASE WHEN v_had THEN 'extend' ELSE 'grant' END, v_me.profile_id, v_until);
  RETURN v_until;
END $$;
REVOKE ALL ON FUNCTION public.set_support_access(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_support_access(integer) TO authenticated;

-- Nightly: ended access is removed and support people still inside are sent home.
CREATE FUNCTION public.expire_support_access()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_n integer := 0;
  c record;
  r record;
BEGIN
  FOR c IN SELECT company_id FROM public.company_support_access WHERE until <= now() LOOP
    FOR r IN SELECT auth_user_id FROM public.staff_profiles
              WHERE company_id = c.company_id AND is_support AND auth_user_id IS NOT NULL LOOP
      PERFORM public.support_send_home(r.auth_user_id, 'leave');
    END LOOP;
    DELETE FROM public.company_support_access WHERE company_id = c.company_id;
    INSERT INTO public.support_access_log (company_id, action) VALUES (c.company_id, 'expire');
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END $$;
REVOKE ALL ON FUNCTION public.expire_support_access() FROM PUBLIC, anon, authenticated;

-- ── 6. staff_profiles_lock_guard (115) + the switch exception ────────────────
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
      OR NEW.active IS DISTINCT FROM OLD.active)
     AND NOT (coalesce(public.current_user_can_manage_staff(), false)
              AND OLD.company_id = public.current_staff_company_id()) THEN
    RAISE EXCEPTION 'Only a manager can change roles, permissions or active status' USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.staff_profiles_lock_guard() FROM PUBLIC, anon, authenticated;

-- ── 7. export_company_files (168): not for support rows ──────────────────────
DO $do$
DECLARE
  v_def text;
  c_old text := $q$WHERE sp.auth_user_id = auth.uid() AND sp.role = 'admin' AND sp.active$q$;
  c_new text := $q$WHERE sp.auth_user_id = auth.uid() AND sp.role = 'admin' AND sp.active AND NOT sp.is_support /* [232] */$q$;
BEGIN
  SELECT pg_get_functiondef('public.export_company_files()'::regprocedure) INTO v_def;
  IF (length(v_def) - length(replace(v_def, c_old, ''))) / length(c_old) <> 1 THEN
    RAISE EXCEPTION 'Migration 232: export_company_files admin check not found exactly once';
  END IF;
  EXECUTE replace(v_def, c_old, c_new);
END;
$do$;

COMMIT;

-- ── 8. Nightly expiry (outside the transaction: pg_cron manages its own) ─────
SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'expire-support-access';
SELECT cron.schedule(
  'expire-support-access',
  '23 2 * * *',
  $$SELECT public.expire_support_access()$$
);
