-- Migration 217: e-mails from the company's own address + an image in offer e-mails
--
-- 1. company_email_senders: one row per company that wants its guest e-mails to come from its own
--    address (e.g. info@epicvans.sk) instead of CamperFlow's. The address must be on the row's
--    domain, and a domain belongs to one company only. Staff of the company read the row; managers
--    add it and change the address. Only the server sets status / verified_at /
--    resend_domain_id / records (service-role key in /api/staff/company/email-sender, approved by
--    Kevin 2026-12-23), after Resend confirms the DNS records, so no company can mark a domain
--    verified itself. Managers may change the address on the same domain; a new domain, or removing
--    the sender, goes through that route too (service role), which also removes the old domain from
--    Resend, so a domain a company gave up can't be picked up already verified by another company.
-- 2. company_email_sender(company): the verified address, or NULL. Used by every route that
--    e-mails guests (some run without a session: widget, guest pages, cron). It returns only an
--    address that already appears as the sender of the company's e-mails.
-- 3. Storage bucket offer-images: public read (the image is linked from the e-mail); managers
--    upload and delete only in their own company's folder. JPEG / PNG / WebP up to 2 MB.
-- 4. customer_offer_sends.image_url: the image a send carried (log only).
--
-- Rollback: supabase/rollback/217_company_email_sender_offer_images_rollback.sql

BEGIN;

-- ── 1. Company sender ────────────────────────────────────────────────────────
CREATE TABLE public.company_email_senders (
  company_id        uuid PRIMARY KEY REFERENCES public.companies(id) ON DELETE CASCADE,
  address           text NOT NULL CHECK (char_length(address) BETWEEN 3 AND 254 AND address = lower(btrim(address))),
  domain            text NOT NULL CHECK (domain = lower(domain)
                      AND domain ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$'),
  status            text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'verified', 'failed')),
  resend_domain_id  text,
  records           jsonb NOT NULL DEFAULT '[]'::jsonb,
  verified_at       timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT company_email_senders_address_on_domain
    CHECK (address ~ '^[a-z0-9._%+-]+@[a-z0-9.-]+$' AND split_part(address, '@', 2) = domain)
);
CREATE UNIQUE INDEX company_email_senders_domain_key ON public.company_email_senders (domain);

-- Managers may only set the address (and the domain when adding the row); anything else they send
-- is reset or kept as it was. A new row always starts 'pending' until the server checks it.
CREATE OR REPLACE FUNCTION public.company_email_senders_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
  NEW.updated_at := now();
  IF current_user = 'authenticated' THEN
    IF TG_OP = 'INSERT' THEN
      NEW.status := 'pending'; NEW.verified_at := NULL; NEW.resend_domain_id := NULL; NEW.records := '[]'::jsonb;
      NEW.created_at := now();
    ELSE
      NEW.company_id := OLD.company_id;
      NEW.created_at := OLD.created_at;
      IF NEW.domain IS DISTINCT FROM OLD.domain THEN
        RAISE EXCEPTION 'change the domain in Company settings' USING ERRCODE = 'P0001', HINT = 'domain_locked';
      END IF;
      NEW.status := OLD.status;
      NEW.verified_at := OLD.verified_at;
      NEW.resend_domain_id := OLD.resend_domain_id;
      NEW.records := OLD.records;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.company_email_senders_guard() FROM PUBLIC, anon;

CREATE TRIGGER company_email_senders_guard
  BEFORE INSERT OR UPDATE ON public.company_email_senders
  FOR EACH ROW EXECUTE FUNCTION public.company_email_senders_guard();

ALTER TABLE public.company_email_senders ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.company_email_senders FROM anon;
REVOKE DELETE, TRUNCATE ON public.company_email_senders FROM authenticated;
GRANT SELECT, INSERT, UPDATE ON public.company_email_senders TO authenticated;

CREATE POLICY company_email_senders_staff_select ON public.company_email_senders
  FOR SELECT TO authenticated
  USING (company_id = (SELECT public.current_staff_company_id()));
CREATE POLICY company_email_senders_manager_insert ON public.company_email_senders
  FOR INSERT TO authenticated
  WITH CHECK (company_id = (SELECT public.current_staff_company_id()) AND (SELECT public.current_staff_can_manage()));
CREATE POLICY company_email_senders_manager_update ON public.company_email_senders
  FOR UPDATE TO authenticated
  USING (company_id = (SELECT public.current_staff_company_id()) AND (SELECT public.current_staff_can_manage()))
  WITH CHECK (company_id = (SELECT public.current_staff_company_id()) AND (SELECT public.current_staff_can_manage()));

-- ── 2. The verified sender, for the e-mail routes ───────────────────────────
CREATE OR REPLACE FUNCTION public.company_email_sender(p_company_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT s.address FROM public.company_email_senders s
   WHERE s.company_id = p_company_id AND s.status = 'verified'
$$;
REVOKE ALL ON FUNCTION public.company_email_sender(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.company_email_sender(uuid) TO anon, authenticated;

-- ── 3. Offer images ──────────────────────────────────────────────────────────
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('offer-images', 'offer-images', true, 2097152, ARRAY['image/jpeg', 'image/png', 'image/webp'])
ON CONFLICT (id) DO NOTHING;

CREATE POLICY "Staff read own company offer images"
  ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'offer-images' AND (storage.foldername(name))[1] = public.current_staff_company_id()::text);
CREATE POLICY "Managers upload own company offer images"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'offer-images' AND (storage.foldername(name))[1] = public.current_staff_company_id()::text
              AND public.current_staff_can_manage());
CREATE POLICY "Managers delete own company offer images"
  ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'offer-images' AND (storage.foldername(name))[1] = public.current_staff_company_id()::text
         AND public.current_staff_can_manage());

-- ── 4. Log the image of a send ───────────────────────────────────────────────
ALTER TABLE public.customer_offer_sends
  ADD COLUMN IF NOT EXISTS image_url text CHECK (image_url IS NULL OR char_length(image_url) <= 500);

COMMIT;
