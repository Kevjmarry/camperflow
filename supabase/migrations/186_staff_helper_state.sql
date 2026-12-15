-- 186: Page helper (red arrow tours), approved by Kevin 2026-12-14.
--
-- Each staff member's own helper switch and the page tours they have already seen, remembered on
-- every device. One row per staff profile, always scoped to the company.
--   * Only the staff member reads and writes their own row (RLS: own profile in own company).
--   * "On for new people only": every staff member who exists today gets a row with the helper
--     OFF. Someone without a row (joins later, or a new company) gets the helper ON; the app writes
--     their row the first time they switch it off or finish a tour.
-- No functions, no service-role key, nothing for anon.
-- Rollback: supabase/rollback/186_rollback.sql

BEGIN;

CREATE TABLE public.staff_helper_state (
  profile_id  uuid        PRIMARY KEY REFERENCES public.staff_profiles(profile_id) ON DELETE CASCADE,
  company_id  uuid        NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  enabled     boolean     NOT NULL DEFAULT true,
  seen        text[]      NOT NULL DEFAULT '{}' CHECK (cardinality(seen) <= 200),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_staff_helper_state_company ON public.staff_helper_state (company_id);

ALTER TABLE public.staff_helper_state ENABLE ROW LEVEL SECURITY;
CREATE POLICY staff_helper_state_select ON public.staff_helper_state
  FOR SELECT TO authenticated
  USING (company_id = (SELECT public.current_staff_company_id())
         AND profile_id = (SELECT public.current_staff_profile_id()));
CREATE POLICY staff_helper_state_insert ON public.staff_helper_state
  FOR INSERT TO authenticated
  WITH CHECK (company_id = (SELECT public.current_staff_company_id())
              AND profile_id = (SELECT public.current_staff_profile_id()));
CREATE POLICY staff_helper_state_update ON public.staff_helper_state
  FOR UPDATE TO authenticated
  USING (company_id = (SELECT public.current_staff_company_id())
         AND profile_id = (SELECT public.current_staff_profile_id()))
  WITH CHECK (company_id = (SELECT public.current_staff_company_id())
              AND profile_id = (SELECT public.current_staff_profile_id()));
REVOKE ALL ON public.staff_helper_state FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE ON public.staff_helper_state TO authenticated;

-- Everyone already using CamperFlow starts with the helper off.
INSERT INTO public.staff_helper_state (profile_id, company_id, enabled)
SELECT sp.profile_id, sp.company_id, false
  FROM public.staff_profiles sp
 WHERE sp.company_id IS NOT NULL
ON CONFLICT (profile_id) DO NOTHING;

COMMIT;
