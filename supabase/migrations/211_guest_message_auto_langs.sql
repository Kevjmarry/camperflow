-- 211: Guest messages, whole-e-mail editor (Kevin, 2026-12-22).
--   * subject_xx / body_xx: a company's own subject and whole e-mail text per guest language
--     (NULL = CamperFlow's text). Locked blocks like [[details]] are kept in by the app; a stored
--     text missing one still gets it added when sent.
--   * auto_langs: languages CamperFlow translated from the company's text. Those are translated
--     again when the text changes; a language changed by hand is not listed and is kept.
-- RLS and grants of guest_message_settings (203) cover the new columns: staff read, managers write.
-- get_order_guest_message (the widget's reader, 203) also returns subject and body; everything
-- else in it is unchanged.

BEGIN;

ALTER TABLE public.guest_message_settings
  ADD COLUMN subject_sk text CHECK (subject_sk IS NULL OR char_length(subject_sk) <= 200),
  ADD COLUMN subject_en text CHECK (subject_en IS NULL OR char_length(subject_en) <= 200),
  ADD COLUMN subject_cs text CHECK (subject_cs IS NULL OR char_length(subject_cs) <= 200),
  ADD COLUMN subject_pl text CHECK (subject_pl IS NULL OR char_length(subject_pl) <= 200),
  ADD COLUMN subject_de text CHECK (subject_de IS NULL OR char_length(subject_de) <= 200),
  ADD COLUMN body_sk text CHECK (body_sk IS NULL OR char_length(body_sk) <= 2000),
  ADD COLUMN body_en text CHECK (body_en IS NULL OR char_length(body_en) <= 2000),
  ADD COLUMN body_cs text CHECK (body_cs IS NULL OR char_length(body_cs) <= 2000),
  ADD COLUMN body_pl text CHECK (body_pl IS NULL OR char_length(body_pl) <= 2000),
  ADD COLUMN body_de text CHECK (body_de IS NULL OR char_length(body_de) <= 2000),
  ADD COLUMN auto_langs text[] NOT NULL DEFAULT '{}'
    CONSTRAINT guest_message_settings_auto_langs_check CHECK (auto_langs <@ ARRAY['sk', 'en', 'cs', 'pl', 'de']::text[]);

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
  v_subject text;
  v_body    text;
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
    RETURN jsonb_build_object('ok', true, 'auto_send', true, 'text', NULL, 'subject', NULL, 'body', NULL);
  END IF;
  CASE lower(left(coalesce(v_locale, ''), 2))
    WHEN 'sk' THEN v_text := v_s.text_sk; v_subject := v_s.subject_sk; v_body := v_s.body_sk;
    WHEN 'en' THEN v_text := v_s.text_en; v_subject := v_s.subject_en; v_body := v_s.body_en;
    WHEN 'cs' THEN v_text := v_s.text_cs; v_subject := v_s.subject_cs; v_body := v_s.body_cs;
    WHEN 'pl' THEN v_text := v_s.text_pl; v_subject := v_s.subject_pl; v_body := v_s.body_pl;
    WHEN 'de' THEN v_text := v_s.text_de; v_subject := v_s.subject_de; v_body := v_s.body_de;
    ELSE NULL;
  END CASE;
  RETURN jsonb_build_object('ok', true, 'auto_send', v_s.auto_send,
    'text', nullif(btrim(coalesce(v_text, '')), ''),
    'subject', nullif(btrim(coalesce(v_subject, '')), ''),
    'body', nullif(btrim(coalesce(v_body, '')), ''));
END;
$$;
REVOKE ALL ON FUNCTION public.get_order_guest_message(text, uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_order_guest_message(text, uuid, uuid, text) TO anon, authenticated;

COMMIT;
