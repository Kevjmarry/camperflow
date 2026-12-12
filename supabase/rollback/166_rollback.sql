-- Rollback for migration 166 (new function only). The export then has no file list:
-- roll back the app change too, or the export leaves the files out.
BEGIN;
DROP FUNCTION IF EXISTS public.export_company_files();
COMMIT;
