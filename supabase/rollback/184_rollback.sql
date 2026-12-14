-- Rollback 184: removes card payment for gift vouchers. get_voucher_order_payment goes back to
-- its 182 definition (the live one before 184). Vouchers already paid by card stay valid.

BEGIN;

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
           'reply_to', coalesce(nullif(btrim(cs.widget_request_email), ''), c.email))
    FROM public.vouchers v
    JOIN public.company_settings cs ON cs.id = v.company_id
    JOIN public.companies c ON c.id = v.company_id
   WHERE v.id = p_voucher_id AND v.source = 'widget' AND v.status = 'pending_payment'
     AND v.created_at > now() - interval '10 minutes'
$$;
REVOKE ALL ON FUNCTION public.get_voucher_order_payment(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_voucher_order_payment(uuid) TO anon, authenticated;

DROP FUNCTION IF EXISTS public.voucher_system_emailed(uuid, uuid);
DROP FUNCTION IF EXISTS public.voucher_system_card_paid(uuid, uuid, numeric, text, text);
DROP FUNCTION IF EXISTS public.get_voucher_card_checkout(uuid);
DROP FUNCTION IF EXISTS public.voucher_card_open(uuid);

ALTER TABLE public.vouchers DROP COLUMN IF EXISTS stripe_payment_ref;
ALTER TABLE public.company_settings DROP COLUMN IF EXISTS voucher_card_enabled;

COMMIT;
