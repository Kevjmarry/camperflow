-- Undo for demo_b_setup.sql: removes "Alpine Demo B (e2e)" and everything that belongs to it
-- (company_id references cascade). Touches no other company. The test login itself stays in
-- Supabase → Authentication; delete it there if it is no longer needed.

BEGIN;

DO $$
BEGIN
  IF (SELECT name FROM public.companies WHERE id = 'e2eb0000-0000-4000-8000-00000000000b') IS DISTINCT FROM 'Alpine Demo B (e2e)' THEN
    RAISE EXCEPTION 'Alpine Demo B not found (or renamed): nothing deleted';
  END IF;
END $$;

-- Rows that block deleting legal documents (ON DELETE RESTRICT) go first.
DELETE FROM public.contracts         WHERE company_id = 'e2eb0000-0000-4000-8000-00000000000b';
DELETE FROM public.terms_acceptances WHERE company_id = 'e2eb0000-0000-4000-8000-00000000000b';
DELETE FROM public.companies WHERE id = 'e2eb0000-0000-4000-8000-00000000000b';

COMMIT;
