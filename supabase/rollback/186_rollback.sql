-- Rollback 186: remove the page helper state (each person's helper switch and seen tours).
-- The app then treats everyone as new (helper on) until it is rolled forward again.

BEGIN;
DROP TABLE IF EXISTS public.staff_helper_state;
COMMIT;
