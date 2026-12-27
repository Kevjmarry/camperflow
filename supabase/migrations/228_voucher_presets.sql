-- 228: quick amounts on the gift voucher form, per company (Kevin 2026-12-27, Epic: 100 / 250 / 500).
-- Until now the widget's voucher form had fixed quick picks (min ×1/×2/×5, or 50/100/200 with no
-- minimum) and started with the first one selected. company_settings.voucher_presets holds 1–4
-- amounts the company chooses (NULL = the form's default 100 / 250 / 500); the form now starts with
-- nothing selected. The free amount field and the minimum stay as they are.
-- get_widget_voucher_options: 224's definition plus 'presets'.
-- Rollback: supabase/rollback/228_voucher_presets_rollback.sql

BEGIN;

ALTER TABLE public.company_settings
  ADD COLUMN IF NOT EXISTS voucher_presets numeric[]
  CHECK (voucher_presets IS NULL OR (cardinality(voucher_presets) BETWEEN 1 AND 4
         AND 0 < ALL (voucher_presets) AND 100000 >= ALL (voucher_presets)));

CREATE OR REPLACE FUNCTION public.get_widget_voucher_options(p_company_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object('min', cs.voucher_min_amount, 'months', cs.voucher_validity_months,
                            'currency', coalesce(cs.booking_currency, 'EUR'), 'terms', cs.voucher_terms,
                            'terms_i18n', cs.voucher_terms_i18n, 'presets', cs.voucher_presets)
    FROM public.company_settings cs
   WHERE cs.id = p_company_id AND public.voucher_widget_open(p_company_id)
$$;
REVOKE ALL ON FUNCTION public.get_widget_voucher_options(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_widget_voucher_options(uuid) TO anon, authenticated;

COMMIT;
