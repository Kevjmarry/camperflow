-- Rollback for migration 164: removes demo_set_addons (new in 164). Turn the demo add-ons back on
-- first if a presenter left them off:
--   UPDATE public.company_addons SET enabled = true, trial_ends_at = NULL
--    WHERE company_id IN ('aa8c5a35-8c06-4dee-8c13-7b3523f549d2', 'e2eb0000-0000-4000-8000-00000000000b')
--      AND addon_key IN ('online_booking', 'digital_contracts');
BEGIN;
DROP FUNCTION IF EXISTS public.demo_set_addons(boolean, boolean);
COMMIT;
