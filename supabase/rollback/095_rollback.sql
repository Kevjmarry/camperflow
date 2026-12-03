-- Rollback for migration 095: restores the live state before 095 (094's original check,
-- which lets a nameless fee/package through).

BEGIN;

ALTER TABLE public.booking_charges DROP CONSTRAINT IF EXISTS booking_charges_name_required;

ALTER TABLE public.booking_charges
  ADD CHECK (kind = 'extra' OR jsonb_typeof(name_i18n) = 'object');

COMMIT;
