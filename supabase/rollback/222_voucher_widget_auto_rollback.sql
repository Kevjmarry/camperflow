-- Rollback 222: put back voucher_widget_open exactly as migration 182 defined it (live definition).
CREATE OR REPLACE FUNCTION public.voucher_widget_open(p_company_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT coalesce((SELECT cs.vouchers_enabled AND cs.voucher_widget_enabled AND cs.widget_public_enabled
                     FROM public.company_settings cs WHERE cs.id = p_company_id), false)
     AND public.company_has_addon(p_company_id, 'online_booking')
$$;
REVOKE ALL ON FUNCTION public.voucher_widget_open(uuid) FROM PUBLIC, anon, authenticated;
