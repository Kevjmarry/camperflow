-- Rollback for migration 092: restores the live state before 092.

BEGIN;

CREATE POLICY trigger_insert_bypass_rls ON public.checklist_instance_items
  FOR INSERT TO public WITH CHECK (true);

GRANT INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.checklist_instance_items TO anon;
GRANT INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.checklist_templates TO anon;
GRANT INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.checklist_template_items TO anon;

COMMIT;
