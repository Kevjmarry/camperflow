-- 203: Guest messages page, part 2 (Kevin, 2026-12-21).
-- Per company and per guest e-mail:
--   * own text in each guest language (≤ 1,000 characters), put in one fixed place in the e-mail;
--     empty = nothing added (no fallback to another language);
--   * "Send automatically" on/off for the e-mails CamperFlow sends by itself. Off = CamperFlow
--     doesn't e-mail the guest; everything else (booking, payments, contract) works as before.
-- Staff of the company read; managers write (RLS, like company_locations in 194).
-- The two senders without a staff login (widget booking request, widget voucher order) read their
-- one setting through get_order_guest_message(): only for the order just made (id + secret token
-- or a widget voucher, both under 10 minutes old), so nothing else of any company is readable.
-- Nothing changes for any company until a manager saves a setting: no row = on, no own text.

BEGIN;

CREATE TABLE public.guest_message_settings (
  company_id  uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  message_key text NOT NULL CHECK (message_key IN (
    'request_received', 'request_approved', 'request_declined',
    'payment_request', 'payment_reminder', 'payment_received', 'invoice',
    'contract_copy', 'checkin_link', 'pickup_reminder', 'voucher_payment', 'voucher_sent')),
  auto_send   boolean NOT NULL DEFAULT true,
  text_sk     text CHECK (text_sk IS NULL OR char_length(text_sk) <= 1000),
  text_en     text CHECK (text_en IS NULL OR char_length(text_en) <= 1000),
  text_cs     text CHECK (text_cs IS NULL OR char_length(text_cs) <= 1000),
  text_pl     text CHECK (text_pl IS NULL OR char_length(text_pl) <= 1000),
  text_de     text CHECK (text_de IS NULL OR char_length(text_de) <= 1000),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, message_key),
  -- Only e-mails CamperFlow sends by itself can be switched off; the others go out when staff press a button.
  CONSTRAINT guest_message_settings_switchable CHECK (auto_send OR message_key IN (
    'request_received', 'request_approved', 'request_declined', 'payment_request',
    'payment_received', 'contract_copy', 'voucher_payment', 'voucher_sent'))
);

ALTER TABLE public.guest_message_settings ENABLE ROW LEVEL SECURITY;
CREATE POLICY guest_message_settings_staff_select ON public.guest_message_settings
  FOR SELECT TO authenticated
  USING (company_id = (SELECT public.current_staff_company_id()));
CREATE POLICY guest_message_settings_manager_insert ON public.guest_message_settings
  FOR INSERT TO authenticated
  WITH CHECK (company_id = (SELECT public.current_staff_company_id()) AND (SELECT public.current_staff_can_manage()));
CREATE POLICY guest_message_settings_manager_update ON public.guest_message_settings
  FOR UPDATE TO authenticated
  USING      (company_id = (SELECT public.current_staff_company_id()) AND (SELECT public.current_staff_can_manage()))
  WITH CHECK (company_id = (SELECT public.current_staff_company_id()) AND (SELECT public.current_staff_can_manage()));
CREATE POLICY guest_message_settings_manager_delete ON public.guest_message_settings
  FOR DELETE TO authenticated
  USING (company_id = (SELECT public.current_staff_company_id()) AND (SELECT public.current_staff_can_manage()));
GRANT SELECT, INSERT, UPDATE, DELETE ON public.guest_message_settings TO authenticated;
REVOKE ALL ON public.guest_message_settings FROM anon;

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

COMMIT;
