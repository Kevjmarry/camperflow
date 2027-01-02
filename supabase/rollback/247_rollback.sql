-- Rollback 247: restores the live policies read from pg_policies on 2027-01-01.

BEGIN;

DROP POLICY IF EXISTS customers_managers ON public.customers;
CREATE POLICY customers_company ON public.customers
  FOR ALL TO public
  USING      (company_id = current_staff_company_id())
  WITH CHECK (company_id = current_staff_company_id());

DROP POLICY IF EXISTS booking_payments_managers_select ON public.booking_payments;
CREATE POLICY "Staff read own company payments" ON public.booking_payments
  FOR SELECT TO authenticated
  USING (company_id = (SELECT current_staff_company_id()));
-- booking_deposit_paid(uuid) is kept: the live app calls it (deposit auto-tick); it is company-scoped
-- and answers only yes or no.

DROP POLICY IF EXISTS vehicle_issues_delete_managers ON public.vehicle_issues;
CREATE POLICY "Staff can delete vehicle issues" ON public.vehicle_issues
  FOR DELETE TO authenticated
  USING (vehicle_id IN (SELECT v.id FROM vehicles v JOIN staff_profiles sp ON sp.company_id = v.company_id
                         WHERE sp.auth_user_id = (SELECT auth.uid())));

DROP POLICY IF EXISTS checklist_instances_select ON public.checklist_instances;
DROP POLICY IF EXISTS checklist_instances_insert ON public.checklist_instances;
DROP POLICY IF EXISTS checklist_instances_update ON public.checklist_instances;
DROP POLICY IF EXISTS checklist_instances_delete ON public.checklist_instances;

CREATE POLICY checklist_instances_company ON public.checklist_instances
  FOR ALL TO public
  USING      (company_id = current_staff_company_id())
  WITH CHECK (company_id = current_staff_company_id());
CREATE POLICY checklist_instances_delete ON public.checklist_instances
  FOR DELETE TO public
  USING (company_id = (((SELECT auth.jwt()) ->> 'company_id'))::uuid
         AND EXISTS (SELECT 1 FROM staff_profiles sp WHERE sp.auth_user_id = (SELECT auth.uid()) AND sp.can_manage = true));
CREATE POLICY checklist_instances_insert ON public.checklist_instances
  FOR INSERT TO public
  WITH CHECK (company_id = (((SELECT auth.jwt()) ->> 'company_id'))::uuid
    AND EXISTS (SELECT 1 FROM staff_profiles sp WHERE sp.auth_user_id = (SELECT auth.uid())
      AND (sp.can_manage = true OR (sp.can_clean = true AND checklist_instances.checklist_type = 'cleaning')
           OR (sp.can_mechanical = true AND checklist_instances.checklist_type = 'mechanical'))));
CREATE POLICY checklist_instances_select ON public.checklist_instances
  FOR SELECT TO public
  USING (company_id = (((SELECT auth.jwt()) ->> 'company_id'))::uuid
    AND EXISTS (SELECT 1 FROM staff_profiles sp WHERE sp.auth_user_id = (SELECT auth.uid())
      AND (sp.can_manage = true OR (sp.can_clean = true AND checklist_instances.checklist_type = 'cleaning')
           OR (sp.can_mechanical = true AND checklist_instances.checklist_type = 'mechanical'))));
CREATE POLICY checklist_instances_update ON public.checklist_instances
  FOR UPDATE TO public
  USING (company_id = (((SELECT auth.jwt()) ->> 'company_id'))::uuid
    AND EXISTS (SELECT 1 FROM staff_profiles sp WHERE sp.auth_user_id = (SELECT auth.uid())
      AND (sp.can_manage = true OR (sp.can_clean = true AND checklist_instances.checklist_type = 'cleaning')
           OR (sp.can_mechanical = true AND checklist_instances.checklist_type = 'mechanical'))))
  WITH CHECK (company_id = (((SELECT auth.jwt()) ->> 'company_id'))::uuid
    AND EXISTS (SELECT 1 FROM staff_profiles sp WHERE sp.auth_user_id = (SELECT auth.uid())
      AND (sp.can_manage = true OR (sp.can_clean = true AND checklist_instances.checklist_type = 'cleaning')
           OR (sp.can_mechanical = true AND checklist_instances.checklist_type = 'mechanical'))));

COMMIT;
