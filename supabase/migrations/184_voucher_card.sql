-- Migration 184: gift vouchers, pay by card. Agreed with Kevin 2026-12-14.
--   * Company choice: company_settings.voucher_card_enabled (default OFF), a box under
--     Company → Payments → Card payments. Card is offered for vouchers only when card payment is on
--     (payment_card_enabled), this box is ticked, vouchers are on and the company's own Stripe
--     account is active. Every voucher buyer then sees it (no EU rule: the buyer's country is unknown).
--   * get_voucher_card_checkout (anon): what the card route needs, only for a voucher waiting for
--     payment, at most 60 days old. The voucher id is the buyer's link (payment e-mail, widget).
--   * get_voucher_order_payment (anon, 182) also says whether card is offered.
--   * voucher_system_card_paid / voucher_system_emailed: service role only, for the Stripe Connect
--     webhook (service key already approved for it, 162). The paid voucher becomes valid exactly as
--     with "Mark paid" (method card).
-- Rollback: supabase/rollback/184_rollback.sql

BEGIN;

-- ── 1. Settings and columns ──────────────────────────────────────────────────
ALTER TABLE public.company_settings
  ADD COLUMN IF NOT EXISTS voucher_card_enabled boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.company_settings.voucher_card_enabled IS
  'Offer card payment for gift vouchers too (184). Needs payment_card_enabled and an active Stripe account.';

ALTER TABLE public.vouchers
  ADD COLUMN IF NOT EXISTS stripe_payment_ref text;

-- ── 2. Internal: is card offered for this company's vouchers? ────────────────
CREATE OR REPLACE FUNCTION public.voucher_card_open(p_company_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.company_settings cs
      JOIN public.companies c ON c.id = cs.id
     WHERE cs.id = p_company_id
       AND cs.vouchers_enabled AND cs.payment_card_enabled AND cs.voucher_card_enabled
       AND c.stripe_connect_status = 'active' AND c.stripe_connect_account_id IS NOT NULL)
$$;
REVOKE ALL ON FUNCTION public.voucher_card_open(uuid) FROM PUBLIC, anon, authenticated;

-- ── 3. Card checkout details (anon, by voucher id) ───────────────────────────
CREATE OR REPLACE FUNCTION public.get_voucher_card_checkout(p_voucher_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
           'account', c.stripe_connect_account_id,
           'voucher_id', v.id, 'company_id', v.company_id, 'number', v.number,
           'amount', v.amount, 'currency', v.currency, 'locale', v.locale,
           'company', coalesce(nullif(btrim(cs.name), ''), c.name),
           'email', v.buyer_email)
    FROM public.vouchers v
    JOIN public.company_settings cs ON cs.id = v.company_id
    JOIN public.companies c ON c.id = v.company_id
   WHERE v.id = p_voucher_id
     AND v.status = 'pending_payment'
     AND v.created_at > now() - interval '60 days'
     AND public.voucher_card_open(v.company_id)
$$;
REVOKE ALL ON FUNCTION public.get_voucher_card_checkout(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_voucher_card_checkout(uuid) TO anon, authenticated;

-- ── 4. Widget order payment details: as in 182, plus 'card' ──────────────────
CREATE OR REPLACE FUNCTION public.get_voucher_order_payment(p_voucher_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
           'company_name', coalesce(nullif(btrim(cs.name), ''), c.name),
           'iban', cs.payment_iban, 'bic', cs.payment_bic,
           'account_name', coalesce(nullif(btrim(cs.payment_account_name), ''), nullif(btrim(cs.name), ''), c.name),
           'reply_to', coalesce(nullif(btrim(cs.widget_request_email), ''), c.email),
           'card', public.voucher_card_open(v.company_id))
    FROM public.vouchers v
    JOIN public.company_settings cs ON cs.id = v.company_id
    JOIN public.companies c ON c.id = v.company_id
   WHERE v.id = p_voucher_id AND v.source = 'widget' AND v.status = 'pending_payment'
     AND v.created_at > now() - interval '10 minutes'
$$;
REVOKE ALL ON FUNCTION public.get_voucher_order_payment(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_voucher_order_payment(uuid) TO anon, authenticated;

-- ── 5. Webhook (service role): card paid → valid, as with "Mark paid" ────────
-- Returns {voucher, changed}; a repeated event for the same payment changes nothing.
CREATE OR REPLACE FUNCTION public.voucher_system_card_paid(
  p_voucher_id uuid, p_company_id uuid, p_amount numeric, p_currency text, p_ref text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_v public.vouchers;
  v_months integer;
  v_own_invoice boolean;
  v_today date;
BEGIN
  SELECT * INTO v_v FROM public.vouchers
   WHERE id = p_voucher_id AND company_id = p_company_id FOR UPDATE;
  IF v_v.id IS NULL THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002'; END IF;
  IF v_v.status = 'active' AND v_v.stripe_payment_ref IS NOT DISTINCT FROM p_ref THEN
    RETURN jsonb_build_object('voucher', to_jsonb(v_v), 'changed', false);
  END IF;
  IF v_v.status <> 'pending_payment' THEN RAISE EXCEPTION 'not_pending' USING ERRCODE = 'P0001'; END IF;
  IF upper(coalesce(p_currency, '')) <> upper(v_v.currency) OR round(coalesce(p_amount, 0), 2) < v_v.amount THEN
    RAISE EXCEPTION 'amount_mismatch' USING ERRCODE = 'P0001';
  END IF;
  SELECT cs.voucher_validity_months, cs.payment_own_invoice INTO v_months, v_own_invoice
    FROM public.company_settings cs WHERE cs.id = v_v.company_id;
  v_today := (now() AT TIME ZONE public.company_tz(v_v.company_id))::date;
  UPDATE public.vouchers SET
    status = 'active', paid_at = now(), paid_method = 'card', paid_by = NULL, stripe_payment_ref = p_ref,
    issued_at = now(), expires_at = (v_today + make_interval(months => coalesce(v_months, 12)))::date,
    invoice_status = CASE WHEN vat_mode = 'single' AND NOT coalesce(v_own_invoice, false) THEN 'to_send' ELSE 'none' END
  WHERE id = v_v.id RETURNING * INTO v_v;
  RETURN jsonb_build_object('voucher', to_jsonb(v_v), 'changed', true);
END;
$$;
REVOKE ALL ON FUNCTION public.voucher_system_card_paid(uuid, uuid, numeric, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.voucher_system_card_paid(uuid, uuid, numeric, text, text) TO service_role;

CREATE OR REPLACE FUNCTION public.voucher_system_emailed(p_voucher_id uuid, p_company_id uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE public.vouchers SET emailed_at = now() WHERE id = p_voucher_id AND company_id = p_company_id;
$$;
REVOKE ALL ON FUNCTION public.voucher_system_emailed(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.voucher_system_emailed(uuid, uuid) TO service_role;

COMMIT;
