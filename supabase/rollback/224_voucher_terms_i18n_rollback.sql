-- Rollback 224: back to the 182 definition and no per-language terms.
CREATE OR REPLACE FUNCTION public.get_widget_voucher_options(p_company_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object('min', cs.voucher_min_amount, 'months', cs.voucher_validity_months,
                            'currency', coalesce(cs.booking_currency, 'EUR'), 'terms', cs.voucher_terms)
    FROM public.company_settings cs
   WHERE cs.id = p_company_id AND public.voucher_widget_open(p_company_id)
$$;
REVOKE ALL ON FUNCTION public.get_widget_voucher_options(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_widget_voucher_options(uuid) TO anon, authenticated;

ALTER TABLE public.company_settings DROP COLUMN IF EXISTS voucher_terms_i18n;
