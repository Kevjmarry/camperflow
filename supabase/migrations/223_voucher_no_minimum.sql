-- 223 (Kevin 2026-12-26): gift vouchers may have no minimum amount. voucher_min_amount = 0 means
-- "no minimum" (Pricing → Vouchers → No minimum). create_voucher / submit_voucher_order already
-- refuse amounts below the minimum and vouchers.amount keeps CHECK (amount > 0), so a voucher is
-- still never €0. Only the settings check changes (> 0 → >= 0).
-- Rollback: supabase/rollback/223_voucher_no_minimum_rollback.sql

DO $$
DECLARE c record;
BEGIN
  FOR c IN
    SELECT con.conname FROM pg_constraint con
     WHERE con.conrelid = 'public.company_settings'::regclass AND con.contype = 'c'
       AND pg_get_constraintdef(con.oid) ILIKE '%voucher_min_amount%'
  LOOP
    EXECUTE format('ALTER TABLE public.company_settings DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;

ALTER TABLE public.company_settings
  ADD CONSTRAINT company_settings_voucher_min_amount_check CHECK (voucher_min_amount >= 0);
