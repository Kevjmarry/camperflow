-- Rollback 146: remove demo_restore (the reset route then needs its pre-146 version again).
DROP FUNCTION IF EXISTS public.demo_restore(jsonb, boolean);
