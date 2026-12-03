-- Rollback for migration 094: restores the live state before 094.
-- Before 094 none of these tables existed, so the rollback removes them.
-- WARNING: deletes all fees, extra prices, packages and per-vehicle overrides entered since 094.

BEGIN;

DROP TABLE IF EXISTS public.booking_charge_overrides;
DROP TABLE IF EXISTS public.booking_package_items;
DROP TABLE IF EXISTS public.booking_charges;

COMMIT;
