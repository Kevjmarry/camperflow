-- 247: worker data limits, part 1 (Kevin 2027-01-01).
--
-- Live policies read from pg_policies on 2027-01-01 (the repo copies are out of date).
--
--   1. customers: guest contacts become managers only. The live policy "customers_company"
--      let every staff member read, change and delete them. No worker page reads them.
--   2. booking_payments: managers only. Workers only needed "is the deposit paid?" on a
--      handover checklist; that is now booking_deposit_paid(booking_id).
--   3. vehicle_issues: workers still see, report and update problems; only managers delete.
--   4. checklist_instances: the company-wide ALL policy let any staff member delete any
--      checklist. The old role policies compare against a JWT 'company_id' claim that does
--      not exist (see 024), so they never matched and are dropped. Read / add / change stay
--      company-wide (handover staff need the cleaning status of a van); delete is managers only.
--
-- booking_requests is unchanged: handover staff build contracts from the request's saved
-- guests, packages and discount. It moves with bookings in part 2.
--
-- Safety: the migration stops if any SECURITY INVOKER function still reads customers or
-- booking_payments, because such a function would start seeing nothing for workers.

BEGIN;

DO $$
DECLARE v_list text;
BEGIN
  SELECT string_agg(p.proname, ', ' ORDER BY p.proname) INTO v_list
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.prokind = 'f' AND NOT p.prosecdef
     AND p.prosrc ~* '\m(public\.)?(customers|booking_payments)\M'
     -- Checked 2027-01-01: confirm_booking_request runs only for managers; sync_balance_invoice_sent
     -- fires inside the SECURITY DEFINER payment functions; push_still_relevant runs only in the
     -- nightly push job; staff_profiles_support_guard only names customers in a comment.
     AND p.proname NOT IN ('confirm_booking_request', 'sync_balance_invoice_sent',
                           'push_still_relevant', 'staff_profiles_support_guard');
  IF v_list IS NOT NULL THEN
    RAISE EXCEPTION '247 stopped: SECURITY INVOKER functions read customers or booking_payments: %', v_list;
  END IF;
END $$;

-- ── 1. customers: managers only ─────────────────────────────────────────────
DROP POLICY IF EXISTS customers_company ON public.customers;
DROP POLICY IF EXISTS customers_managers ON public.customers;
CREATE POLICY customers_managers ON public.customers
  FOR ALL TO authenticated
  USING      (company_id = (SELECT public.current_staff_company_id()) AND (SELECT public.current_staff_can_manage()))
  WITH CHECK (company_id = (SELECT public.current_staff_company_id()) AND (SELECT public.current_staff_can_manage()));

-- ── 2. booking_payments: managers only, plus a deposit check for handovers ──
DROP POLICY IF EXISTS "Staff read own company payments" ON public.booking_payments;
DROP POLICY IF EXISTS booking_payments_managers_select ON public.booking_payments;
CREATE POLICY booking_payments_managers_select ON public.booking_payments
  FOR SELECT TO authenticated
  USING (company_id = (SELECT public.current_staff_company_id()) AND (SELECT public.current_staff_can_manage()));

CREATE OR REPLACE FUNCTION public.booking_deposit_paid(p_booking_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.booking_payments bp
     WHERE bp.booking_id = p_booking_id
       AND bp.company_id = public.current_staff_company_id()
       AND bp.kind = 'deposit'
       AND bp.status = 'paid'
  )
$$;
REVOKE ALL ON FUNCTION public.booking_deposit_paid(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.booking_deposit_paid(uuid) TO authenticated;

-- ── 3. vehicle_issues: only managers delete ─────────────────────────────────
DROP POLICY IF EXISTS "Staff can delete vehicle issues" ON public.vehicle_issues;
DROP POLICY IF EXISTS vehicle_issues_delete_managers ON public.vehicle_issues;
CREATE POLICY vehicle_issues_delete_managers ON public.vehicle_issues
  FOR DELETE TO authenticated
  USING (
    (SELECT public.current_staff_can_manage())
    AND vehicle_id IN (SELECT v.id FROM public.vehicles v
                        WHERE v.company_id = (SELECT public.current_staff_company_id()))
  );

-- ── 4. checklist_instances: company-wide use, managers delete ───────────────
DROP POLICY IF EXISTS checklist_instances_company ON public.checklist_instances;
DROP POLICY IF EXISTS checklist_instances_select  ON public.checklist_instances;
DROP POLICY IF EXISTS checklist_instances_insert  ON public.checklist_instances;
DROP POLICY IF EXISTS checklist_instances_update  ON public.checklist_instances;
DROP POLICY IF EXISTS checklist_instances_delete  ON public.checklist_instances;

CREATE POLICY checklist_instances_select ON public.checklist_instances
  FOR SELECT TO authenticated
  USING (company_id = (SELECT public.current_staff_company_id()));
CREATE POLICY checklist_instances_insert ON public.checklist_instances
  FOR INSERT TO authenticated
  WITH CHECK (company_id = (SELECT public.current_staff_company_id()));
CREATE POLICY checklist_instances_update ON public.checklist_instances
  FOR UPDATE TO authenticated
  USING      (company_id = (SELECT public.current_staff_company_id()))
  WITH CHECK (company_id = (SELECT public.current_staff_company_id()));
CREATE POLICY checklist_instances_delete ON public.checklist_instances
  FOR DELETE TO authenticated
  USING (company_id = (SELECT public.current_staff_company_id()) AND (SELECT public.current_staff_can_manage()));

COMMIT;
