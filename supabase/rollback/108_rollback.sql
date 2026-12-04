-- Rollback for migration 108: back to 107's contract_role (fixed list) and vehicles.starlink_data_limit.
-- Codes outside the old list (vip / projector / starlink) are cleared; the Starlink limit comes back empty.

BEGIN;

DROP INDEX IF EXISTS public.booking_charges_one_contract_code;
ALTER TABLE public.booking_charges DROP CONSTRAINT IF EXISTS booking_charges_contract_code_check;
UPDATE public.booking_charges SET contract_code = NULL
 WHERE contract_code IS NOT NULL AND contract_code NOT IN ('vip', 'projector', 'starlink');
ALTER TABLE public.booking_charges RENAME COLUMN contract_code TO contract_role;
ALTER TABLE public.booking_charges
  ADD CONSTRAINT booking_charges_contract_role_check
  CHECK (contract_role IS NULL OR contract_role IN ('vip', 'projector', 'starlink'));
CREATE UNIQUE INDEX booking_charges_one_contract_role
  ON public.booking_charges (company_id, contract_role) WHERE contract_role IS NOT NULL;

ALTER TABLE public.vehicles
  ADD COLUMN starlink_data_limit text CHECK (starlink_data_limit IS NULL OR char_length(starlink_data_limit) <= 100);

COMMIT;
