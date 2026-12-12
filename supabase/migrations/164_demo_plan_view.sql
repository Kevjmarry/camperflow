-- Migration 164: demo plan view. Lets a manager of a DEMO company switch its paid add-ons
-- (Online booking, Digital contracts) on and off, to show prospects what each plan level gives:
-- Complete (both), Standard (neither), or one of them. Real companies cannot call it: the caller
-- must be a manager of Alpine (demo) or Alpine Demo B (e2e copy), and only the caller's own
-- company changes. The demo reset switches both back on.
-- Rollback: supabase/rollback/164_rollback.sql

BEGIN;

CREATE OR REPLACE FUNCTION public.demo_set_addons(p_online_booking boolean, p_digital_contracts boolean)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_company uuid := public.current_staff_company_id();
BEGIN
  IF v_company IS NULL
     OR v_company NOT IN ('aa8c5a35-8c06-4dee-8c13-7b3523f549d2'::uuid, 'e2eb0000-0000-4000-8000-00000000000b'::uuid)
     OR NOT coalesce(public.current_staff_can_manage(), false) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF p_online_booking IS NULL OR p_digital_contracts IS NULL THEN
    RAISE EXCEPTION 'invalid_input' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.company_addons (company_id, addon_key, enabled, included_in_plan, activated_at, trial_ends_at)
  VALUES (v_company, 'online_booking', p_online_booking, true, now(), NULL),
         (v_company, 'digital_contracts', p_digital_contracts, true, now(), NULL)
  ON CONFLICT (company_id, addon_key)
  DO UPDATE SET enabled = EXCLUDED.enabled, trial_ends_at = NULL;

  RETURN jsonb_build_object('online_booking', p_online_booking, 'digital_contracts', p_digital_contracts);
END;
$$;
REVOKE ALL ON FUNCTION public.demo_set_addons(boolean, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.demo_set_addons(boolean, boolean) TO authenticated;

COMMIT;
