-- 222 (Kevin 2026-12-26): "Buy a gift voucher" in every widget as long as the company has gift
-- vouchers set up. The voucher shop is open in the widget when vouchers are on, the widget is public
-- and the company has the Online booking add-on; the separate "Sell gift vouchers in the widget"
-- switch (voucher_widget_enabled) no longer counts. The column stays (unused) so a rollback is clean.
-- Rollback: supabase/rollback/222_voucher_widget_auto_rollback.sql (182 definition).

CREATE OR REPLACE FUNCTION public.voucher_widget_open(p_company_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT coalesce((SELECT cs.vouchers_enabled AND cs.widget_public_enabled
                     FROM public.company_settings cs WHERE cs.id = p_company_id), false)
     AND public.company_has_addon(p_company_id, 'online_booking')
$$;
REVOKE ALL ON FUNCTION public.voucher_widget_open(uuid) FROM PUBLIC, anon, authenticated;
