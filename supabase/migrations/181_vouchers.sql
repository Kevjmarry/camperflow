-- Migration 181: gift vouchers, part V1 (staff sell + redeem). Agreed with Kevin 2026-12-14.
--   * A company sells vouchers of any amount from a minimum (default €100), valid N months from
--     issue (default 12). Staff create one (buyer, optional recipient and message, delivery by
--     e-mail or by post), the buyer pays by bank transfer (QR) or cash, a manager marks it paid:
--     the voucher becomes active and, for e-mail delivery, the PDF goes out at once.
--   * Redeeming: on a booking, a manager types the code and an amount. It becomes a paid
--     booking_payments row (kind 'voucher', method 'voucher', linked to the voucher). The rest of
--     the voucher stays for later bookings. A booking made before the voucher expires can still
--     use it later. Release a redemption (e.g. a cancelled booking) and the money is back on it.
--   * Tax: single-purpose vouchers are invoiced when sold (voucher invoice_status 'to_send'),
--     multi-purpose vouchers when used (the voucher payment gets invoice_status 'to_send').
--     The company chooses; CamperFlow never issues tax invoices.
--   * The voucher's balance is never stored: amount minus its live voucher payments.
--   * Writes only through the SECURITY DEFINER functions below (managers, own company).
-- Rollback: supabase/rollback/181_rollback.sql

BEGIN;

-- ── 1. Settings ──────────────────────────────────────────────────────────────
ALTER TABLE public.company_settings
  ADD COLUMN IF NOT EXISTS vouchers_enabled        boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS voucher_min_amount      numeric(12,2) NOT NULL DEFAULT 100 CHECK (voucher_min_amount > 0),
  ADD COLUMN IF NOT EXISTS voucher_validity_months integer NOT NULL DEFAULT 12 CHECK (voucher_validity_months BETWEEN 1 AND 60),
  ADD COLUMN IF NOT EXISTS voucher_vat_mode        text NOT NULL DEFAULT 'multi' CHECK (voucher_vat_mode IN ('single', 'multi')),
  ADD COLUMN IF NOT EXISTS voucher_terms           text CHECK (voucher_terms IS NULL OR char_length(voucher_terms) <= 2000);

COMMENT ON COLUMN public.company_settings.vouchers_enabled IS 'Gift vouchers on (181).';

-- ── 2. Vouchers ──────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.vouchers (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id      uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  number          text NOT NULL,
  code            text NOT NULL,
  amount          numeric(12,2) NOT NULL CHECK (amount > 0 AND amount <= 100000),
  currency        text NOT NULL DEFAULT 'EUR' CHECK (char_length(currency) = 3),
  status          text NOT NULL DEFAULT 'pending_payment' CHECK (status IN ('pending_payment', 'active', 'cancelled')),
  buyer_name      text NOT NULL CHECK (char_length(buyer_name) BETWEEN 1 AND 200),
  buyer_email     text CHECK (buyer_email IS NULL OR char_length(buyer_email) <= 254),
  buyer_phone     text CHECK (buyer_phone IS NULL OR char_length(buyer_phone) <= 40),
  recipient_name  text CHECK (recipient_name IS NULL OR char_length(recipient_name) <= 200),
  message         text CHECK (message IS NULL OR char_length(message) <= 500),
  delivery        text NOT NULL DEFAULT 'email' CHECK (delivery IN ('email', 'post')),
  postal_address  text CHECK (postal_address IS NULL OR char_length(postal_address) <= 500),
  vat_mode        text NOT NULL DEFAULT 'multi' CHECK (vat_mode IN ('single', 'multi')),
  locale          text NOT NULL DEFAULT 'en' CHECK (locale IN ('en', 'de', 'sk', 'cs', 'pl')),
  paid_at         timestamptz,
  paid_method     text CHECK (paid_method IS NULL OR paid_method IN ('transfer', 'cash', 'card')),
  paid_by         uuid REFERENCES public.staff_profiles(profile_id) ON DELETE SET NULL,
  issued_at       timestamptz,
  expires_at      date,
  emailed_at      timestamptz,
  sent_at         timestamptz,
  invoice_status  text NOT NULL DEFAULT 'none' CHECK (invoice_status IN ('none', 'to_send', 'sent')),
  invoice_sent_at timestamptz,
  source          text NOT NULL DEFAULT 'staff' CHECK (source IN ('staff', 'widget')),
  note            text CHECK (note IS NULL OR char_length(note) <= 500),
  created_by      uuid REFERENCES public.staff_profiles(profile_id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  cancelled_at    timestamptz,
  UNIQUE (company_id, number),
  UNIQUE (company_id, code)
);
CREATE INDEX IF NOT EXISTS vouchers_company_idx ON public.vouchers (company_id, created_at DESC);

ALTER TABLE public.vouchers ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Staff read own company vouchers" ON public.vouchers;
CREATE POLICY "Staff read own company vouchers" ON public.vouchers
  FOR SELECT TO authenticated
  USING (company_id = (SELECT public.current_staff_company_id()));
-- No insert / update / delete policies: changes go through the functions below.
REVOKE ALL ON public.vouchers FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.vouchers FROM authenticated;
GRANT SELECT ON public.vouchers TO authenticated;

-- Voucher numbers: per company per year, e.g. V-2027-0001 (the bank reference; the code stays secret).
CREATE TABLE IF NOT EXISTS public.voucher_number_counters (
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  year       integer NOT NULL,
  last_no    integer NOT NULL DEFAULT 0,
  PRIMARY KEY (company_id, year)
);
ALTER TABLE public.voucher_number_counters ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.voucher_number_counters FROM PUBLIC, anon, authenticated;

-- ── 3. Voucher payments on bookings ──────────────────────────────────────────
ALTER TABLE public.booking_payments
  ADD COLUMN IF NOT EXISTS voucher_id uuid REFERENCES public.vouchers(id);
CREATE INDEX IF NOT EXISTS booking_payments_voucher_idx ON public.booking_payments (voucher_id) WHERE voucher_id IS NOT NULL;
ALTER TABLE public.booking_payments DROP CONSTRAINT IF EXISTS booking_payments_kind_check;
ALTER TABLE public.booking_payments ADD CONSTRAINT booking_payments_kind_check
  CHECK (kind IN ('first', 'balance', 'full', 'deposit', 'custom', 'voucher'));
ALTER TABLE public.booking_payments DROP CONSTRAINT IF EXISTS booking_payments_method_check;
ALTER TABLE public.booking_payments ADD CONSTRAINT booking_payments_method_check
  CHECK (method IN ('transfer', 'cash', 'card', 'voucher'));
ALTER TABLE public.booking_payments DROP CONSTRAINT IF EXISTS booking_payments_voucher_link;
ALTER TABLE public.booking_payments ADD CONSTRAINT booking_payments_voucher_link
  CHECK ((kind = 'voucher') = (voucher_id IS NOT NULL));

-- ── 4. Functions ─────────────────────────────────────────────────────────────
-- Money left on a voucher (internal).
CREATE OR REPLACE FUNCTION public.voucher_balance(p_voucher_id uuid)
RETURNS numeric
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT round(v.amount - coalesce((SELECT sum(p.amount) FROM public.booking_payments p
                                     WHERE p.voucher_id = v.id AND p.company_id = v.company_id
                                       AND p.status <> 'cancelled'), 0), 2)
    FROM public.vouchers v WHERE v.id = p_voucher_id
$$;
REVOKE ALL ON FUNCTION public.voucher_balance(uuid) FROM PUBLIC, anon, authenticated;

-- Create a voucher (managers). Waits for payment until a manager marks it paid.
CREATE OR REPLACE FUNCTION public.create_voucher(
  p_amount numeric, p_buyer_name text, p_buyer_email text DEFAULT NULL, p_buyer_phone text DEFAULT NULL,
  p_recipient_name text DEFAULT NULL, p_message text DEFAULT NULL, p_delivery text DEFAULT 'email',
  p_postal_address text DEFAULT NULL, p_note text DEFAULT NULL, p_locale text DEFAULT 'en'
)
RETURNS public.vouchers
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_staff record;
  v_settings record;
  v_year integer;
  v_no integer;
  v_code text;
  v_row public.vouchers;
BEGIN
  SELECT * INTO v_staff FROM public.payment_staff();
  IF v_staff.company_id IS NULL OR NOT v_staff.manager THEN
    RAISE EXCEPTION 'no_permission' USING ERRCODE = '42501';
  END IF;
  SELECT cs.vouchers_enabled, cs.voucher_min_amount, cs.voucher_vat_mode, cs.booking_currency INTO v_settings
    FROM public.company_settings cs WHERE cs.id = v_staff.company_id;
  IF NOT coalesce(v_settings.vouchers_enabled, false) THEN RAISE EXCEPTION 'vouchers_off' USING ERRCODE = 'P0001'; END IF;
  IF p_amount IS NULL OR p_amount > 100000 THEN RAISE EXCEPTION 'bad_amount' USING ERRCODE = '22023'; END IF;
  IF p_amount < coalesce(v_settings.voucher_min_amount, 100) THEN RAISE EXCEPTION 'below_min' USING ERRCODE = '22023'; END IF;
  IF nullif(trim(p_buyer_name), '') IS NULL THEN RAISE EXCEPTION 'name_required' USING ERRCODE = '22023'; END IF;
  IF p_delivery NOT IN ('email', 'post') THEN RAISE EXCEPTION 'bad_delivery' USING ERRCODE = '22023'; END IF;
  IF p_delivery = 'email' AND nullif(trim(p_buyer_email), '') IS NULL THEN RAISE EXCEPTION 'email_required' USING ERRCODE = '22023'; END IF;
  IF p_locale NOT IN ('en', 'de', 'sk', 'cs', 'pl') THEN RAISE EXCEPTION 'bad_locale' USING ERRCODE = '22023'; END IF;
  IF p_delivery = 'post' AND nullif(trim(p_postal_address), '') IS NULL THEN RAISE EXCEPTION 'address_required' USING ERRCODE = '22023'; END IF;

  v_year := extract(year FROM (now() AT TIME ZONE public.company_tz(v_staff.company_id)))::integer;
  INSERT INTO public.voucher_number_counters AS c (company_id, year, last_no)
  VALUES (v_staff.company_id, v_year, 1)
  ON CONFLICT (company_id, year) DO UPDATE SET last_no = c.last_no + 1
  RETURNING last_no INTO v_no;

  -- 8 hex characters, e.g. 3F9A-0C2E (no O / I / L to misread); unique per company.
  LOOP
    v_code := upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));
    v_code := substr(v_code, 1, 4) || '-' || substr(v_code, 5, 4);
    EXIT WHEN NOT EXISTS (SELECT 1 FROM public.vouchers WHERE company_id = v_staff.company_id AND code = v_code);
  END LOOP;

  INSERT INTO public.vouchers (company_id, number, code, amount, currency, buyer_name, buyer_email, buyer_phone,
                               recipient_name, message, delivery, postal_address, vat_mode, note, created_by, locale)
  VALUES (v_staff.company_id, 'V-' || v_year || '-' || lpad(v_no::text, 4, '0'), v_code, round(p_amount, 2),
          coalesce(v_settings.booking_currency, 'EUR'), trim(p_buyer_name), nullif(lower(trim(p_buyer_email)), ''),
          nullif(trim(p_buyer_phone), ''), nullif(trim(p_recipient_name), ''), nullif(trim(p_message), ''), p_delivery,
          nullif(trim(p_postal_address), ''), coalesce(v_settings.voucher_vat_mode, 'multi'), nullif(trim(p_note), ''),
          v_staff.profile_id, p_locale)
  RETURNING * INTO v_row;
  RETURN v_row;
END;
$$;
REVOKE ALL ON FUNCTION public.create_voucher(numeric, text, text, text, text, text, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_voucher(numeric, text, text, text, text, text, text, text, text, text) TO authenticated;

-- Change a voucher of the caller's company (managers):
--   paid (p_method transfer / cash / card): active from today, expires after the company's months;
--   cancel: only while nothing of it was used; emailed / sent (posted); invoice_sent;
--   expiry (p_date): a new expiry date for an active voucher;
--   delete: a cancelled voucher never used on any booking (a mistake, or test data).
CREATE OR REPLACE FUNCTION public.update_voucher(
  p_voucher_id uuid, p_action text, p_method text DEFAULT NULL, p_date date DEFAULT NULL
)
RETURNS public.vouchers
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_staff record;
  v_v public.vouchers;
  v_months integer;
  v_own_invoice boolean;
  v_today date;
BEGIN
  SELECT * INTO v_staff FROM public.payment_staff();
  IF v_staff.company_id IS NULL OR NOT v_staff.manager THEN
    RAISE EXCEPTION 'no_permission' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_v FROM public.vouchers
   WHERE id = p_voucher_id AND company_id = v_staff.company_id FOR UPDATE;
  IF v_v.id IS NULL THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002'; END IF;
  v_today := (now() AT TIME ZONE public.company_tz(v_staff.company_id))::date;

  IF p_action = 'paid' THEN
    IF v_v.status <> 'pending_payment' THEN RAISE EXCEPTION 'not_pending' USING ERRCODE = 'P0001'; END IF;
    IF coalesce(p_method, 'transfer') NOT IN ('transfer', 'cash', 'card') THEN RAISE EXCEPTION 'bad_method' USING ERRCODE = '22023'; END IF;
    SELECT cs.voucher_validity_months, cs.payment_own_invoice INTO v_months, v_own_invoice
      FROM public.company_settings cs WHERE cs.id = v_staff.company_id;
    UPDATE public.vouchers SET
      status = 'active', paid_at = now(), paid_method = coalesce(p_method, 'transfer'), paid_by = v_staff.profile_id,
      issued_at = now(), expires_at = (v_today + make_interval(months => coalesce(v_months, 12)))::date,
      invoice_status = CASE WHEN vat_mode = 'single' AND NOT coalesce(v_own_invoice, false) THEN 'to_send' ELSE 'none' END
    WHERE id = v_v.id RETURNING * INTO v_v;
  ELSIF p_action = 'cancel' THEN
    IF v_v.status = 'cancelled' THEN RETURN v_v; END IF;
    IF EXISTS (SELECT 1 FROM public.booking_payments p
                WHERE p.voucher_id = v_v.id AND p.company_id = v_v.company_id AND p.status <> 'cancelled') THEN
      RAISE EXCEPTION 'voucher_used' USING ERRCODE = 'P0001';
    END IF;
    UPDATE public.vouchers SET status = 'cancelled', cancelled_at = now() WHERE id = v_v.id RETURNING * INTO v_v;
  ELSIF p_action = 'emailed' THEN
    UPDATE public.vouchers SET emailed_at = now() WHERE id = v_v.id RETURNING * INTO v_v;
  ELSIF p_action = 'sent' THEN
    UPDATE public.vouchers SET sent_at = now() WHERE id = v_v.id RETURNING * INTO v_v;
  ELSIF p_action = 'invoice_sent' THEN
    UPDATE public.vouchers SET invoice_status = 'sent', invoice_sent_at = now() WHERE id = v_v.id RETURNING * INTO v_v;
  ELSIF p_action = 'delete' THEN
    IF v_v.status <> 'cancelled' THEN RAISE EXCEPTION 'not_cancelled' USING ERRCODE = 'P0001'; END IF;
    IF EXISTS (SELECT 1 FROM public.booking_payments p WHERE p.voucher_id = v_v.id) THEN
      RAISE EXCEPTION 'voucher_used' USING ERRCODE = 'P0001';
    END IF;
    DELETE FROM public.vouchers WHERE id = v_v.id;
  ELSIF p_action = 'expiry' THEN
    IF v_v.status <> 'active' THEN RAISE EXCEPTION 'not_active' USING ERRCODE = 'P0001'; END IF;
    IF p_date IS NULL OR p_date < v_today THEN RAISE EXCEPTION 'bad_date' USING ERRCODE = '22023'; END IF;
    UPDATE public.vouchers SET expires_at = p_date WHERE id = v_v.id RETURNING * INTO v_v;
  ELSE
    RAISE EXCEPTION 'bad_action' USING ERRCODE = '22023';
  END IF;
  RETURN v_v;
END;
$$;
REVOKE ALL ON FUNCTION public.update_voucher(uuid, text, text, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_voucher(uuid, text, text, date) TO authenticated;

-- Use a voucher on a booking of the caller's company (managers): a paid voucher payment.
-- The voucher must be active, in the booking's currency, with enough left, and either still
-- valid today or the booking made before it expired.
CREATE OR REPLACE FUNCTION public.redeem_voucher(p_booking_id uuid, p_code text, p_amount numeric)
RETURNS public.booking_payments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_staff record;
  v_booking record;
  v_v public.vouchers;
  v_settings record;
  v_today date;
  v_year integer;
  v_no integer;
  v_row public.booking_payments;
BEGIN
  SELECT * INTO v_staff FROM public.payment_staff();
  IF v_staff.company_id IS NULL OR NOT v_staff.manager THEN
    RAISE EXCEPTION 'no_permission' USING ERRCODE = '42501';
  END IF;
  SELECT b.id, b.status, b.created_at INTO v_booking
    FROM public.bookings b WHERE b.id = p_booking_id AND b.company_id = v_staff.company_id;
  IF v_booking.id IS NULL THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002'; END IF;
  IF v_booking.status = 'cancelled' THEN RAISE EXCEPTION 'booking_cancelled' USING ERRCODE = 'P0001'; END IF;
  IF p_amount IS NULL OR p_amount <= 0 OR p_amount > 100000 THEN RAISE EXCEPTION 'bad_amount' USING ERRCODE = '22023'; END IF;

  SELECT * INTO v_v FROM public.vouchers
   WHERE company_id = v_staff.company_id AND code = upper(trim(p_code)) FOR UPDATE;
  IF v_v.id IS NULL THEN RAISE EXCEPTION 'voucher_not_found' USING ERRCODE = 'P0002'; END IF;
  IF v_v.status <> 'active' THEN RAISE EXCEPTION 'voucher_not_active' USING ERRCODE = 'P0001'; END IF;
  v_today := (now() AT TIME ZONE public.company_tz(v_staff.company_id))::date;
  IF v_v.expires_at < v_today
     AND (v_booking.created_at AT TIME ZONE public.company_tz(v_staff.company_id))::date > v_v.expires_at THEN
    RAISE EXCEPTION 'voucher_expired' USING ERRCODE = 'P0001';
  END IF;
  SELECT cs.booking_currency, cs.payment_own_invoice INTO v_settings
    FROM public.company_settings cs WHERE cs.id = v_staff.company_id;
  IF v_v.currency <> coalesce(v_settings.booking_currency, 'EUR') THEN RAISE EXCEPTION 'currency_mismatch' USING ERRCODE = 'P0001'; END IF;
  IF round(p_amount, 2) > public.voucher_balance(v_v.id) THEN RAISE EXCEPTION 'voucher_balance' USING ERRCODE = 'P0001'; END IF;

  v_year := extract(year FROM (now() AT TIME ZONE public.company_tz(v_staff.company_id)))::integer;
  INSERT INTO public.payment_number_counters AS c (company_id, year, last_no)
  VALUES (v_staff.company_id, v_year, 1)
  ON CONFLICT (company_id, year) DO UPDATE SET last_no = c.last_no + 1
  RETURNING last_no INTO v_no;

  -- The free-stay trigger (179) refuses this on a free stay.
  INSERT INTO public.booking_payments (company_id, booking_id, number, kind, method, amount, currency, status,
                                       paid_amount, paid_at, paid_by, invoice_status, voucher_id, note, created_by)
  VALUES (v_staff.company_id, p_booking_id, 'PF-' || v_year || '-' || lpad(v_no::text, 4, '0'), 'voucher', 'voucher',
          round(p_amount, 2), v_v.currency, 'paid', round(p_amount, 2), now(), v_staff.profile_id,
          CASE WHEN v_v.vat_mode = 'multi' AND NOT coalesce(v_settings.payment_own_invoice, false) THEN 'to_send' ELSE 'none' END,
          v_v.id, v_v.number, v_staff.profile_id)
  RETURNING * INTO v_row;
  RETURN v_row;
END;
$$;
REVOKE ALL ON FUNCTION public.redeem_voucher(uuid, text, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.redeem_voucher(uuid, text, numeric) TO authenticated;

-- Undo a voucher payment (managers): the money goes back on the voucher. Not once its tax
-- invoice was sent (that needs a credit note from the company's own accounting).
CREATE OR REPLACE FUNCTION public.release_voucher_payment(p_payment_id uuid)
RETURNS public.booking_payments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_staff record;
  v_p public.booking_payments;
BEGIN
  SELECT * INTO v_staff FROM public.payment_staff();
  IF v_staff.company_id IS NULL OR NOT v_staff.manager THEN
    RAISE EXCEPTION 'no_permission' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_p FROM public.booking_payments
   WHERE id = p_payment_id AND company_id = v_staff.company_id FOR UPDATE;
  IF v_p.id IS NULL OR v_p.kind <> 'voucher' THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002'; END IF;
  IF v_p.status = 'cancelled' THEN RETURN v_p; END IF;
  IF v_p.invoice_status = 'sent' THEN RAISE EXCEPTION 'invoice_already_sent' USING ERRCODE = 'P0001'; END IF;
  UPDATE public.booking_payments SET status = 'cancelled', cancelled_at = now(), invoice_status = 'none'
   WHERE id = v_p.id RETURNING * INTO v_p;
  RETURN v_p;
END;
$$;
REVOKE ALL ON FUNCTION public.release_voucher_payment(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.release_voucher_payment(uuid) TO authenticated;

COMMIT;
