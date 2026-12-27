-- 224 (Kevin 2026-12-26): gift voucher terms in every widget language.
-- voucher_terms stays the text the company wrote; voucher_terms_i18n holds it per language
-- ({"sk": "...", "en": "...", ...}), filled by the staff screen's automatic translation.
-- The widget and the voucher PDF show the guest's language, else voucher_terms.

ALTER TABLE public.company_settings
  ADD COLUMN IF NOT EXISTS voucher_terms_i18n jsonb
  CHECK (voucher_terms_i18n IS NULL OR (jsonb_typeof(voucher_terms_i18n) = 'object' AND pg_column_size(voucher_terms_i18n) <= 20000));

-- Same as 182, plus terms_i18n.
CREATE OR REPLACE FUNCTION public.get_widget_voucher_options(p_company_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object('min', cs.voucher_min_amount, 'months', cs.voucher_validity_months,
                            'currency', coalesce(cs.booking_currency, 'EUR'), 'terms', cs.voucher_terms,
                            'terms_i18n', cs.voucher_terms_i18n)
    FROM public.company_settings cs
   WHERE cs.id = p_company_id AND public.voucher_widget_open(p_company_id)
$$;
REVOKE ALL ON FUNCTION public.get_widget_voucher_options(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_widget_voucher_options(uuid) TO anon, authenticated;
