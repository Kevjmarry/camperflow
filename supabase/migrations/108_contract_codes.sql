-- Migration 108: company-neutral contract extras (digital booking flow, Phase 2 PR B)
--
-- 107 tied contract tick boxes to a fixed list (vip / projector / starlink) and gave vehicles a
-- Starlink data limit: both were one company's needs. Instead:
-- 1. booking_charges.contract_role → contract_code: any short code the company chooses for an
--    extra, package or fee (lowercase letters, digits, "_"; e.g. vip, bikes, cleaning_fee), unique
--    per company. Templates use it as {{extra.CODE…}} / {{box:extra.CODE}}.
-- 2. vehicles.starlink_data_limit is dropped (empty and unused; templates ask staff instead with
--    {{ask.…}} fields).
--
-- Rollback: supabase/rollback/108_rollback.sql

BEGIN;

ALTER TABLE public.booking_charges DROP CONSTRAINT booking_charges_contract_role_check;
DROP INDEX public.booking_charges_one_contract_role;
ALTER TABLE public.booking_charges RENAME COLUMN contract_role TO contract_code;
ALTER TABLE public.booking_charges
  ADD CONSTRAINT booking_charges_contract_code_check
  CHECK (contract_code IS NULL OR contract_code ~ '^[a-z][a-z0-9_]{0,29}$');
CREATE UNIQUE INDEX booking_charges_one_contract_code
  ON public.booking_charges (company_id, contract_code) WHERE contract_code IS NOT NULL;

ALTER TABLE public.vehicles DROP COLUMN starlink_data_limit;

COMMIT;
