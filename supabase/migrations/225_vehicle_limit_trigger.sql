-- Migration 225: the plan's van limit in the database (launch billing fixes, 2026-12-26).
-- Until now only POST /api/staff/vehicles checked the limit; putting an archived or sold van back
-- to "active" on the van's edit page (a direct update) went past it.
-- Rule (same as the API route): limit = included_vehicles + purchased_extra_vehicles; a van may
-- become active only while the company's other active vans are fewer than the limit.
--   * limit 0 (no plan synced yet, e.g. a company in its trial) = no limit, as before;
--   * billing_exempt companies (the demo companies, internal) are never limited (160);
--   * the trial / grace / limited states keep working as in 160 (enforce_plan_limits).
-- Fires on INSERT, and on UPDATE OF lifecycle_status only when the van was not active before,
-- so saving an already active van never fails (also not for a company over its limit after a
-- downgrade). An advisory lock per company stops two saves at once from both passing.
-- Rollback: supabase/rollback/225_vehicle_limit_trigger_rollback.sql

BEGIN;

CREATE OR REPLACE FUNCTION public.enforce_vehicle_limit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_limit integer;
  v_exempt boolean;
  v_active integer;
BEGIN
  IF NEW.company_id IS NULL OR NEW.lifecycle_status IS DISTINCT FROM 'active' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.lifecycle_status = 'active' THEN
    RETURN NEW;
  END IF;

  SELECT coalesce(c.included_vehicles, 0) + coalesce(c.purchased_extra_vehicles, 0), coalesce(c.billing_exempt, false)
    INTO v_limit, v_exempt
    FROM public.companies c WHERE c.id = NEW.company_id;
  IF NOT FOUND OR v_exempt OR v_limit <= 0 THEN
    RETURN NEW;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('vehicle_limit:' || NEW.company_id::text, 0));
  SELECT count(*) INTO v_active
    FROM public.vehicles v
   WHERE v.company_id = NEW.company_id
     AND v.lifecycle_status = 'active'
     AND v.id IS DISTINCT FROM NEW.id;
  IF v_active >= v_limit THEN
    RAISE EXCEPTION 'vehicle_limit: the plan allows % active vans', v_limit
      USING ERRCODE = 'P0001', HINT = 'vehicle_limit';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.enforce_vehicle_limit() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS vehicles_van_limit ON public.vehicles;
CREATE TRIGGER vehicles_van_limit
  BEFORE INSERT OR UPDATE OF lifecycle_status ON public.vehicles
  FOR EACH ROW EXECUTE FUNCTION public.enforce_vehicle_limit();

COMMIT;
