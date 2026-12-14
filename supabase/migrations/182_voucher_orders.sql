-- Migration 182: gift vouchers, part V2 (online). Agreed with Kevin 2026-12-14.
--   * Buy online: a "Gift voucher" form inside the booking widget (same iframe; also opened
--     directly with ?view=voucher). submit_voucher_order (anon) creates a voucher waiting for
--     payment (source 'widget'); the server e-mails the buyer the payment details (V1 e-mail)
--     and managers get the 'voucher_ordered' push. Limits: 5 orders per e-mail per day,
--     30 per company per hour.
--   * Use online: a gift voucher code in the booking request form. check_voucher_code (anon)
--     tells the code's holder what is left on it; wrong codes are counted like discount codes
--     (175): 10 per visitor / 100 per company in 15 minutes, then checks stop for a while.
--     apply_request_voucher (anon, request id + secret token, 10 minutes) stores the voucher on
--     the request with the most it may cover (the rental price after discounts). When a manager
--     approves the request, the app uses the voucher (redeem_voucher, 181) for the lower of
--     what is left on it and that maximum.
--   * Both only with company_settings.voucher_widget_enabled (default OFF, so an embedded widget
--     looks the same until the company switches it on), vouchers on, the public widget on, and
--     the Online booking add-on (company_has_addon).
--   * No service-role key. New tables have no grants; anon only gets the functions below.
-- Rollback: supabase/rollback/182_rollback.sql

BEGIN;

-- ── 1. Settings and columns ──────────────────────────────────────────────────
ALTER TABLE public.company_settings
  ADD COLUMN IF NOT EXISTS voucher_widget_enabled boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.company_settings.voucher_widget_enabled IS
  'Gift vouchers in the booking widget: order form and voucher code field (182). Off by default.';

ALTER TABLE public.booking_requests
  ADD COLUMN IF NOT EXISTS voucher_id  uuid REFERENCES public.vouchers(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS voucher_max numeric(12,2) CHECK (voucher_max IS NULL OR voucher_max >= 0);
CREATE INDEX IF NOT EXISTS booking_requests_voucher_idx ON public.booking_requests (voucher_id) WHERE voucher_id IS NOT NULL;

-- Wrong voucher codes (guessing limit), like discount_code_failures (175).
CREATE TABLE IF NOT EXISTS public.voucher_code_failures (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id  uuid NOT NULL,
  visitor     text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS voucher_code_failures_company_idx ON public.voucher_code_failures (company_id, created_at);
ALTER TABLE public.voucher_code_failures ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.voucher_code_failures FROM PUBLIC, anon, authenticated;

-- Push type for managers.
INSERT INTO public.notification_types (key, default_enabled, default_audience, sort_order)
VALUES ('voucher_ordered', true, ARRAY['admins','managers'], 200)
ON CONFLICT (key) DO NOTHING;

-- ── 2. Internal: is the voucher shop open in this company's widget? ──────────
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

-- Internal: an active voucher of the company that can be used on a booking made today.
CREATE OR REPLACE FUNCTION public.voucher_usable(p_company_id uuid, p_code text)
RETURNS public.vouchers
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT v.* FROM public.vouchers v
    JOIN public.company_settings cs ON cs.id = v.company_id
   WHERE v.company_id = p_company_id
     AND v.code = upper(btrim(coalesce(p_code, '')))
     AND v.status = 'active'
     AND v.expires_at >= (now() AT TIME ZONE public.company_tz(p_company_id))::date
     AND v.currency = coalesce(cs.booking_currency, 'EUR')
     AND public.voucher_balance(v.id) > 0
$$;
REVOKE ALL ON FUNCTION public.voucher_usable(uuid, text) FROM PUBLIC, anon, authenticated;

-- ── 3. Public: what the widget's voucher form needs (NULL when the shop is closed) ──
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

-- ── 4. Public: check a voucher code (guessing limit as in 175) ───────────────
-- Returns {"ok":true,"amount":<left>,"currency","expires_at"}, {"ok":false} or {"error":"rate_limited"}.
CREATE OR REPLACE FUNCTION public.check_voucher_code(p_company_id uuid, p_code text)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_headers jsonb;
  v_visitor text;
  v_v       public.vouchers;
BEGIN
  IF p_company_id IS NULL OR NOT public.voucher_widget_open(p_company_id) THEN
    RETURN jsonb_build_object('ok', false);
  END IF;
  BEGIN
    v_headers := nullif(current_setting('request.headers', true), '')::jsonb;
  EXCEPTION WHEN others THEN v_headers := NULL;
  END;
  v_visitor := md5(coalesce(nullif(btrim(v_headers->>'cf-connecting-ip'), ''),
                            nullif(btrim(split_part(v_headers->>'x-forwarded-for', ',', 1)), ''),
                            'unknown'));
  IF (SELECT count(*) FROM public.voucher_code_failures f
       WHERE f.company_id = p_company_id AND f.visitor = v_visitor AND f.created_at > now() - interval '15 minutes') >= 10
     OR (SELECT count(*) FROM public.voucher_code_failures f
       WHERE f.company_id = p_company_id AND f.created_at > now() - interval '15 minutes') >= 100 THEN
    RETURN jsonb_build_object('error', 'rate_limited');
  END IF;

  SELECT * INTO v_v FROM public.voucher_usable(p_company_id, p_code);
  IF v_v.id IS NULL THEN
    INSERT INTO public.voucher_code_failures (company_id, visitor) VALUES (p_company_id, v_visitor);
    DELETE FROM public.voucher_code_failures WHERE created_at < now() - interval '1 day';
    RETURN jsonb_build_object('ok', false);
  END IF;
  RETURN jsonb_build_object('ok', true, 'amount', public.voucher_balance(v_v.id), 'currency', v_v.currency,
                            'expires_at', v_v.expires_at);
END;
$$;
REVOKE ALL ON FUNCTION public.check_voucher_code(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.check_voucher_code(uuid, text) TO anon, authenticated;

-- ── 5. Public: put a voucher on a request just sent (request id + its secret token) ──
CREATE OR REPLACE FUNCTION public.apply_request_voucher(p_request_id uuid, p_token uuid, p_code text, p_max numeric)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_r record;
  v_v public.vouchers;
BEGIN
  IF p_request_id IS NULL OR p_token IS NULL OR p_max IS NULL OR p_max < 0 OR p_max > 100000 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
  END IF;
  SELECT r.id, r.company_id, r.status, r.created_at, r.voucher_id INTO v_r
    FROM public.booking_requests r
   WHERE r.id = p_request_id AND r.notify_token = p_token
   FOR UPDATE;
  IF NOT FOUND OR v_r.status <> 'pending' OR v_r.voucher_id IS NOT NULL
     OR v_r.created_at < now() - interval '10 minutes' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  IF NOT public.voucher_widget_open(v_r.company_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_valid');
  END IF;
  SELECT * INTO v_v FROM public.voucher_usable(v_r.company_id, p_code);
  IF v_v.id IS NULL THEN RETURN jsonb_build_object('ok', false, 'error', 'not_valid'); END IF;
  UPDATE public.booking_requests SET voucher_id = v_v.id, voucher_max = round(p_max, 2) WHERE id = v_r.id;
  RETURN jsonb_build_object('ok', true);
END;
$$;
REVOKE ALL ON FUNCTION public.apply_request_voucher(uuid, uuid, text, numeric) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.apply_request_voucher(uuid, uuid, text, numeric) TO anon, authenticated;

-- ── 6. Public: order a voucher from the widget ───────────────────────────────
-- Returns {"ok":true,"voucher":{…}} with what the server needs for the buyer's e-mail
-- (bank details are the ones the company already shows guests on payment pages), or
-- {"ok":false,"error":…}.
CREATE OR REPLACE FUNCTION public.submit_voucher_order(
  p_company_id uuid, p_amount numeric, p_buyer_name text, p_buyer_email text, p_buyer_phone text DEFAULT NULL,
  p_recipient_name text DEFAULT NULL, p_message text DEFAULT NULL, p_delivery text DEFAULT 'email',
  p_postal_address text DEFAULT NULL, p_locale text DEFAULT 'en'
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_cs    record;
  v_email text := lower(btrim(coalesce(p_buyer_email, '')));
  v_year  integer;
  v_no    integer;
  v_code  text;
  v_v     public.vouchers;
BEGIN
  IF p_company_id IS NULL OR NOT public.voucher_widget_open(p_company_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'disabled');
  END IF;
  SELECT cs.voucher_min_amount, cs.voucher_vat_mode, cs.booking_currency INTO v_cs
    FROM public.company_settings cs WHERE cs.id = p_company_id;
  IF p_amount IS NULL OR p_amount > 100000 OR round(p_amount, 2) <> p_amount
     OR nullif(btrim(coalesce(p_buyer_name, '')), '') IS NULL OR char_length(btrim(p_buyer_name)) > 200
     OR v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' OR char_length(v_email) > 254
     OR p_delivery NOT IN ('email', 'post') OR p_locale NOT IN ('en', 'de', 'sk', 'cs', 'pl')
     OR char_length(coalesce(p_buyer_phone, '')) > 40 OR char_length(coalesce(p_recipient_name, '')) > 200
     OR char_length(coalesce(p_message, '')) > 500 OR char_length(coalesce(p_postal_address, '')) > 500 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
  END IF;
  IF p_amount < coalesce(v_cs.voucher_min_amount, 100) THEN RETURN jsonb_build_object('ok', false, 'error', 'below_min'); END IF;
  IF p_delivery = 'post' AND nullif(btrim(coalesce(p_postal_address, '')), '') IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'address_required');
  END IF;

  -- Spam limits: one buyer, and the whole company.
  PERFORM pg_advisory_xact_lock(hashtext('voucher_order:' || p_company_id::text));
  IF (SELECT count(*) FROM public.vouchers v WHERE v.company_id = p_company_id AND v.source = 'widget'
        AND v.buyer_email = v_email AND v.created_at > now() - interval '1 day') >= 5
     OR (SELECT count(*) FROM public.vouchers v WHERE v.company_id = p_company_id AND v.source = 'widget'
        AND v.created_at > now() - interval '1 hour') >= 30 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'rate_limited');
  END IF;

  v_year := extract(year FROM (now() AT TIME ZONE public.company_tz(p_company_id)))::integer;
  INSERT INTO public.voucher_number_counters AS c (company_id, year, last_no)
  VALUES (p_company_id, v_year, 1)
  ON CONFLICT (company_id, year) DO UPDATE SET last_no = c.last_no + 1
  RETURNING last_no INTO v_no;
  LOOP
    v_code := upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));
    v_code := substr(v_code, 1, 4) || '-' || substr(v_code, 5, 4);
    EXIT WHEN NOT EXISTS (SELECT 1 FROM public.vouchers WHERE company_id = p_company_id AND code = v_code);
  END LOOP;

  INSERT INTO public.vouchers (company_id, number, code, amount, currency, buyer_name, buyer_email, buyer_phone,
                               recipient_name, message, delivery, postal_address, vat_mode, source, locale)
  VALUES (p_company_id, 'V-' || v_year || '-' || lpad(v_no::text, 4, '0'), v_code, p_amount,
          coalesce(v_cs.booking_currency, 'EUR'), btrim(p_buyer_name), v_email, nullif(btrim(p_buyer_phone), ''),
          nullif(btrim(p_recipient_name), ''), nullif(btrim(p_message), ''), p_delivery,
          CASE WHEN p_delivery = 'post' THEN nullif(btrim(p_postal_address), '') END,
          coalesce(v_cs.voucher_vat_mode, 'multi'), 'widget', p_locale)
  RETURNING * INTO v_v;

  IF public.push_enqueue(p_company_id, 'voucher_ordered', 'voucher_ordered:' || v_v.id,
       jsonb_build_object('voucher_id', v_v.id, 'number', v_v.number, 'amount', v_v.amount, 'currency', v_v.currency,
                          'guest_name', v_v.buyer_name, 'path', '/staff/pricing#vouchers')) > 0 THEN
    PERFORM public.push_wake_delivery();
  END IF;

  -- The code is not returned: it reaches the buyer only on the voucher, after payment.
  RETURN jsonb_build_object('ok', true, 'voucher', jsonb_build_object(
    'id', v_v.id, 'number', v_v.number, 'amount', v_v.amount, 'currency', v_v.currency, 'delivery', v_v.delivery,
    'buyer_name', v_v.buyer_name, 'buyer_email', v_v.buyer_email, 'locale', v_v.locale));
END;
$$;
REVOKE ALL ON FUNCTION public.submit_voucher_order(uuid, numeric, text, text, text, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.submit_voucher_order(uuid, numeric, text, text, text, text, text, text, text, text) TO anon, authenticated;

-- Public: the company details for the order's payment e-mail (name, bank, reply-to) — only for a
-- voucher ordered from the widget in the last 10 minutes and still waiting for payment.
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

COMMIT;
