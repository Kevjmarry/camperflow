-- Rollback of 211: guest_message_settings and get_order_guest_message as 203 made them.
BEGIN;

-- The setting for the order just made through the widget (no staff login there).
--   p_kind 'request': booking_requests row with this id AND its notify_token, under 10 minutes old.
--   p_kind 'voucher': widget voucher order with this id, still awaiting payment, under 10 minutes old.
-- Returns { ok, auto_send, text } for that order's company and language; ok=false otherwise.
CREATE OR REPLACE FUNCTION public.get_order_guest_message(p_kind text, p_id uuid, p_token uuid, p_key text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_company uuid;
  v_locale  text;
  v_s       public.guest_message_settings%ROWTYPE;
  v_text    text;
BEGIN
  IF p_id IS NULL OR p_key IS NULL THEN
    RETURN jsonb_build_object('ok', false);
  END IF;
  IF p_kind = 'request' AND p_key = 'request_received' AND p_token IS NOT NULL THEN
    SELECT r.company_id, r.locale INTO v_company, v_locale
      FROM public.booking_requests r
     WHERE r.id = p_id AND r.notify_token = p_token AND r.created_at > now() - interval '10 minutes';
  ELSIF p_kind = 'voucher' AND p_key = 'voucher_payment' THEN
    SELECT v.company_id, v.locale INTO v_company, v_locale
      FROM public.vouchers v
     WHERE v.id = p_id AND v.source = 'widget' AND v.status = 'pending_payment'
       AND v.created_at > now() - interval '10 minutes';
  END IF;
  IF v_company IS NULL THEN
    RETURN jsonb_build_object('ok', false);
  END IF;
  SELECT * INTO v_s FROM public.guest_message_settings s WHERE s.company_id = v_company AND s.message_key = p_key;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', true, 'auto_send', true, 'text', NULL);
  END IF;
  v_text := CASE lower(left(coalesce(v_locale, ''), 2))
    WHEN 'sk' THEN v_s.text_sk WHEN 'en' THEN v_s.text_en WHEN 'cs' THEN v_s.text_cs
    WHEN 'pl' THEN v_s.text_pl WHEN 'de' THEN v_s.text_de ELSE NULL END;
  RETURN jsonb_build_object('ok', true, 'auto_send', v_s.auto_send, 'text', nullif(btrim(coalesce(v_text, '')), ''));
END;
$$;
REVOKE ALL ON FUNCTION public.get_order_guest_message(text, uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_order_guest_message(text, uuid, uuid, text) TO anon, authenticated;


ALTER TABLE public.guest_message_settings
  DROP COLUMN IF EXISTS subject_sk,
  DROP COLUMN IF EXISTS subject_en,
  DROP COLUMN IF EXISTS subject_cs,
  DROP COLUMN IF EXISTS subject_pl,
  DROP COLUMN IF EXISTS subject_de,
  DROP COLUMN IF EXISTS body_sk,
  DROP COLUMN IF EXISTS body_en,
  DROP COLUMN IF EXISTS body_cs,
  DROP COLUMN IF EXISTS body_pl,
  DROP COLUMN IF EXISTS body_de,
  DROP COLUMN IF EXISTS auto_langs;

COMMIT;
