-- Rollback for migration 088: removes the booking number + email guest entry.
-- Nothing else was changed by 088. Revert the start page form together with this.

BEGIN;

DROP FUNCTION IF EXISTS public.get_guest_access_token(text, text);

COMMIT;
