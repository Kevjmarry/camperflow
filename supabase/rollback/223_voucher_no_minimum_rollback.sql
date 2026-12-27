-- Rollback 223: back to a minimum above 0 (181). Companies set to "no minimum" go back to €100.
UPDATE public.company_settings SET voucher_min_amount = 100 WHERE voucher_min_amount = 0;
ALTER TABLE public.company_settings DROP CONSTRAINT IF EXISTS company_settings_voucher_min_amount_check;
ALTER TABLE public.company_settings
  ADD CONSTRAINT company_settings_voucher_min_amount_check CHECK (voucher_min_amount > 0);
