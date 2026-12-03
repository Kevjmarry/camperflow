-- Rollback for migration 096: restores the live state before 096.
-- Before 096 neither object existed, so the rollback removes them.

BEGIN;

DROP FUNCTION IF EXISTS public.get_widget_pricing(uuid);

ALTER TABLE public.company_settings DROP COLUMN IF EXISTS widget_show_prices;

COMMIT;
