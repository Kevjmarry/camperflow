-- Rollback for migration 132 (lawyer review record). 132 only adds objects, so this removes them.
-- The recorded lawyer checks are lost.

BEGIN;

DROP TABLE IF EXISTS public.legal_reviews;  -- also drops its trigger and policies
DROP FUNCTION IF EXISTS public.legal_reviews_fill();

COMMIT;
