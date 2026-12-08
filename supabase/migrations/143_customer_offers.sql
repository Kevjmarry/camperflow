-- 143: Offer broadcast to clients (Kevin 2026-12-08).
-- A manager picks clients on the Customers page, writes one offer, and CamperFlow emails it to each
-- of them (Resend). Every email carries a one-click unsubscribe link; an unsubscribed client is
-- skipped by later offers (booking emails are not affected).
--   1. customers.marketing_opt_out_at + customers.unsubscribe_token (secret, one per client).
--   2. customer_offer_sends: append-only log of each send (who, when, what, how many). The
--      trigger fills sent_by/created_at and caps a company at 500 offer emails per 24 hours.
--   3. unsubscribe_customer_marketing(token): the only way in for guests (anon). Works with the
--      secret token alone and returns just the company's name.
-- Tenant isolation: the log carries company_id; staff read their own company's rows, managers add
-- rows for their own company only; nobody changes or deletes a row; anon has no table access.

BEGIN;

-- ── 1. Opt-out and the secret unsubscribe token ──────────────────────────────
ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS marketing_opt_out_at timestamptz,
  ADD COLUMN IF NOT EXISTS unsubscribe_token uuid NOT NULL DEFAULT gen_random_uuid();
CREATE UNIQUE INDEX IF NOT EXISTS customers_unsubscribe_token_key ON public.customers (unsubscribe_token);

-- ── 2. Send log ──────────────────────────────────────────────────────────────
CREATE TABLE public.customer_offer_sends (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id      uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  subject         text NOT NULL CHECK (char_length(subject) BETWEEN 1 AND 150),
  body            text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 5000),
  recipient_count integer NOT NULL CHECK (recipient_count BETWEEN 1 AND 200),
  sent_by         uuid NOT NULL DEFAULT auth.uid(),
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX customer_offer_sends_company_created_idx ON public.customer_offer_sends (company_id, created_at DESC);

-- Trusted fields and the daily cap. SECURITY INVOKER: counts the company's own rows under RLS.
CREATE OR REPLACE FUNCTION public.customer_offer_sends_fill()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_sent integer;
BEGIN
  NEW.sent_by := auth.uid();
  NEW.created_at := now();
  SELECT coalesce(sum(recipient_count), 0) INTO v_sent
    FROM public.customer_offer_sends
   WHERE company_id = NEW.company_id AND created_at > now() - interval '24 hours';
  IF v_sent + NEW.recipient_count > 500 THEN
    RAISE EXCEPTION 'daily offer limit reached' USING ERRCODE = 'P0001', HINT = 'daily_limit';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.customer_offer_sends_fill() FROM PUBLIC, anon;

CREATE TRIGGER customer_offer_sends_fill
  BEFORE INSERT ON public.customer_offer_sends
  FOR EACH ROW EXECUTE FUNCTION public.customer_offer_sends_fill();

ALTER TABLE public.customer_offer_sends ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.customer_offer_sends FROM anon;
REVOKE UPDATE, DELETE, TRUNCATE ON public.customer_offer_sends FROM authenticated;
GRANT SELECT, INSERT ON public.customer_offer_sends TO authenticated;

CREATE POLICY customer_offer_sends_staff_select ON public.customer_offer_sends
  FOR SELECT TO authenticated
  USING (company_id = (SELECT public.current_staff_company_id()));

CREATE POLICY customer_offer_sends_manager_insert ON public.customer_offer_sends
  FOR INSERT TO authenticated
  WITH CHECK (company_id = (SELECT public.current_staff_company_id()) AND (SELECT public.current_staff_can_manage()));

-- ── 3. Guest unsubscribe (token only) ────────────────────────────────────────
-- Returns the company's name for the confirmation page, or NULL for an unknown token.
-- Idempotent: a second click keeps the first opt-out time.
CREATE OR REPLACE FUNCTION public.unsubscribe_customer_marketing(p_token uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_company uuid;
BEGIN
  IF p_token IS NULL THEN
    RETURN NULL;
  END IF;
  UPDATE public.customers
     SET marketing_opt_out_at = coalesce(marketing_opt_out_at, now())
   WHERE unsubscribe_token = p_token
  RETURNING company_id INTO v_company;
  IF v_company IS NULL THEN
    RETURN NULL;
  END IF;
  RETURN (SELECT coalesce(nullif(trim(cs.name), ''), c.name)
            FROM public.companies c
            LEFT JOIN public.company_settings cs ON cs.id = c.id
           WHERE c.id = v_company);
END;
$$;
REVOKE ALL ON FUNCTION public.unsubscribe_customer_marketing(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.unsubscribe_customer_marketing(uuid) TO anon, authenticated;

COMMIT;
