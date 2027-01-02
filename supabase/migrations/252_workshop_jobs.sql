-- 252: Workshop jobs (Kevin 2027-01-02). A side service next to the rental: mechanical work on the
-- company's own vans and on customers' vans. Kept basic on purpose: what job, on what vehicle, when, who.
--
--   * company_settings.workshop_jobs_enabled (default false): nobody sees anything until a manager
--     switches it on for their company.
--   * workshop_jobs: the job, an own van (vehicle_id) OR a customer's vehicle as free text (vehicle,
--     plate, name, phone: not added to the fleet or the client list), optional note, who does it,
--     when, done.
--   * Who: managers and mechanics (can_mechanical) of the same company, only while the switch is on
--     (current_staff_does_workshop()). Cleaners and other staff see nothing, so a customer's phone
--     number stays with the people doing the work.
--   * A trigger stamps who added it / who finished it and when, keeps company and creator fixed, and
--     only lets a job be given to an active mechanic or manager of the same company.
-- New table, new policies only. Rollback: supabase/rollback/252_rollback.sql

BEGIN;

ALTER TABLE public.company_settings
  ADD COLUMN IF NOT EXISTS workshop_jobs_enabled boolean NOT NULL DEFAULT false;

CREATE TABLE public.workshop_jobs (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id          uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  title               text NOT NULL CHECK (btrim(title) <> '' AND char_length(title) <= 200),
  vehicle_id          uuid REFERENCES public.vehicles(id) ON DELETE SET NULL,
  customer_vehicle    text CHECK (customer_vehicle IS NULL OR char_length(customer_vehicle) <= 120),
  customer_plate      text CHECK (customer_plate IS NULL OR char_length(customer_plate) <= 40),
  customer_name       text CHECK (customer_name IS NULL OR char_length(customer_name) <= 120),
  customer_phone      text CHECK (customer_phone IS NULL OR char_length(customer_phone) <= 40),
  notes               text CHECK (notes IS NULL OR char_length(notes) <= 2000),
  assigned_profile_id uuid REFERENCES public.staff_profiles(profile_id) ON DELETE SET NULL,
  planned_at          timestamptz,
  done                boolean NOT NULL DEFAULT false,
  done_at             timestamptz,
  done_by             uuid REFERENCES public.staff_profiles(profile_id) ON DELETE SET NULL,
  created_by          uuid REFERENCES public.staff_profiles(profile_id) ON DELETE SET NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_workshop_jobs_company_open ON public.workshop_jobs (company_id, done, planned_at);

-- Managers and mechanics of a company that has switched workshop jobs on.
CREATE OR REPLACE FUNCTION public.current_staff_does_workshop()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM   public.staff_profiles sp
    JOIN   public.company_settings cs ON cs.id = sp.company_id
    WHERE  sp.auth_user_id = auth.uid()
      AND  sp.active IS TRUE
      AND  cs.workshop_jobs_enabled IS TRUE
      AND  (sp.role = 'admin' OR sp.can_manage = true OR sp.can_mechanical = true)
  )
$$;
REVOKE ALL ON FUNCTION public.current_staff_does_workshop() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.current_staff_does_workshop() TO authenticated;

CREATE OR REPLACE FUNCTION public.workshop_jobs_stamp()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me uuid;
BEGIN
  NEW.title            := btrim(NEW.title);
  NEW.customer_vehicle := nullif(btrim(coalesce(NEW.customer_vehicle, '')), '');
  NEW.customer_plate   := nullif(btrim(coalesce(NEW.customer_plate, '')), '');
  NEW.customer_name    := nullif(btrim(coalesce(NEW.customer_name, '')), '');
  NEW.customer_phone   := nullif(btrim(coalesce(NEW.customer_phone, '')), '');
  NEW.notes            := nullif(btrim(coalesce(NEW.notes, '')), '');
  NEW.updated_at       := now();

  -- An own van of the same company, or a customer's vehicle in words.
  IF NEW.vehicle_id IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.vehicles v WHERE v.id = NEW.vehicle_id AND v.company_id = NEW.company_id) THEN
      RAISE EXCEPTION 'The van is not in this company' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.customer_vehicle IS NULL AND (
          TG_OP = 'INSERT'
          OR OLD.customer_vehicle IS NOT NULL
          OR (OLD.vehicle_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.vehicles v WHERE v.id = OLD.vehicle_id))
        ) THEN
    -- Refused: a new job without a vehicle, or taking the vehicle off a job. Allowed: an own van
    -- deleted later (ON DELETE SET NULL: the van row is already gone) leaves the job without one,
    -- and that job can still be edited, finished or removed.
    RAISE EXCEPTION 'A workshop job needs a vehicle' USING ERRCODE = '23514';
  END IF;

  -- Given only to an active mechanic or manager of the same company.
  IF NEW.assigned_profile_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.assigned_profile_id IS DISTINCT FROM OLD.assigned_profile_id)
     AND NOT EXISTS (SELECT 1 FROM public.staff_profiles sp
                      WHERE sp.profile_id = NEW.assigned_profile_id AND sp.company_id = NEW.company_id AND sp.active IS TRUE
                        AND (sp.role = 'admin' OR sp.can_manage = true OR sp.can_mechanical = true)) THEN
    RAISE EXCEPTION 'A workshop job goes to a mechanic or a manager of this company' USING ERRCODE = '23514';
  END IF;

  -- No signed-in user = service role, SQL editor or migrations: nothing to stamp.
  IF auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;
  v_me := public.current_staff_profile_id();

  IF TG_OP = 'INSERT' THEN
    NEW.created_by := v_me;
    NEW.created_at := now();
    IF NEW.done THEN NEW.done_at := now(); NEW.done_by := v_me; ELSE NEW.done_at := NULL; NEW.done_by := NULL; END IF;
    RETURN NEW;
  END IF;

  IF NEW.company_id IS DISTINCT FROM OLD.company_id THEN
    RAISE EXCEPTION 'The company of a workshop job cannot be changed' USING ERRCODE = '42501';
  END IF;
  NEW.created_by := OLD.created_by;
  NEW.created_at := OLD.created_at;
  IF NEW.done AND NOT OLD.done THEN
    NEW.done_at := now(); NEW.done_by := v_me;
  ELSIF NOT NEW.done THEN
    NEW.done_at := NULL; NEW.done_by := NULL;
  ELSE
    NEW.done_at := OLD.done_at; NEW.done_by := OLD.done_by;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.workshop_jobs_stamp() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER trg_workshop_jobs_stamp
  BEFORE INSERT OR UPDATE ON public.workshop_jobs
  FOR EACH ROW EXECUTE FUNCTION public.workshop_jobs_stamp();

ALTER TABLE public.workshop_jobs ENABLE ROW LEVEL SECURITY;

CREATE POLICY workshop_jobs_select ON public.workshop_jobs
  FOR SELECT TO authenticated
  USING (company_id = (SELECT public.current_staff_company_id()) AND (SELECT public.current_staff_does_workshop()));
CREATE POLICY workshop_jobs_insert ON public.workshop_jobs
  FOR INSERT TO authenticated
  WITH CHECK (company_id = (SELECT public.current_staff_company_id()) AND (SELECT public.current_staff_does_workshop()));
CREATE POLICY workshop_jobs_update ON public.workshop_jobs
  FOR UPDATE TO authenticated
  USING (company_id = (SELECT public.current_staff_company_id()) AND (SELECT public.current_staff_does_workshop()))
  WITH CHECK (company_id = (SELECT public.current_staff_company_id()) AND (SELECT public.current_staff_does_workshop()));
CREATE POLICY workshop_jobs_delete ON public.workshop_jobs
  FOR DELETE TO authenticated
  USING (company_id = (SELECT public.current_staff_company_id()) AND (SELECT public.current_staff_does_workshop()));

REVOKE ALL ON public.workshop_jobs FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.workshop_jobs TO authenticated;

COMMIT;
