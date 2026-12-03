-- Migration 092: nobody can add checklist items to another company's checklist
--
-- Audit (2026-12-03):
--   - Policy trigger_insert_bypass_rls on checklist_instance_items was INSERT TO public
--     WITH CHECK (true): anyone, even not logged in, could add items to any company's
--     checklist. Not needed (checked read-only):
--       * trg_fn_provision_checklist_instance_items is SECURITY DEFINER owned by postgres,
--         the table owner; the table has no FORCE ROW LEVEL SECURITY, so RLS does not apply.
--       * copy_template_items_to_instance (invoker) runs AFTER INSERT on checklist_instances:
--         as staff it is covered by "Staff can insert checklist instance items" (own
--         company); inside SECURITY DEFINER functions it runs as postgres (owner).
--   - anon held INSERT/UPDATE/DELETE/TRUNCATE/REFERENCES/TRIGGER on checklist_instance_items,
--     checklist_templates and checklist_template_items; guests never write. anon keeps SELECT.
--   - Accepted (low risk): anon can read guest/both checklist templates of every company
--     (names and structure only, no customer data).
--
-- Rollback: supabase/rollback/092_rollback.sql

BEGIN;

DROP POLICY IF EXISTS trigger_insert_bypass_rls ON public.checklist_instance_items;

REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.checklist_instance_items FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.checklist_templates FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.checklist_template_items FROM anon;

COMMIT;
