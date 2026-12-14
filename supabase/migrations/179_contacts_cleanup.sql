-- 179: Contacts cleanup (Kevin 2026-12-14).
--   1. Friends & family: customers.friends_family_at (managers only). Their bookings are "free stays":
--      bookings.free_stay (+ free_stay_deposit = still ask for the deposit). A free stay is worth 0
--      (agreed_price 0, the top total rule), gets no balance-invoice reminder or push, and the
--      database refuses any payment request on it except a deposit.
--   2. Blocked clients (145 do_not_contact_at): a widget request from their e-mail or phone can no
--      longer be confirmed; it can only be declined until a manager clears the flag.
--   3. merge_customers(from, into): moves the duplicate's bookings to the kept client, fills its
--      empty fields, joins the notes, keeps a block / opt-out / friends & family, then deletes the
--      duplicate. delete_customer(id): only clients without bookings. Managers only, own company.
-- Only bookings.customer_id references customers (FK ON DELETE SET NULL, checked live 2026-12-14).

BEGIN;

-- ── 1. Columns ─────────────────────────────────────────────────────────────
ALTER TABLE public.customers
  ADD COLUMN friends_family_at timestamptz;

ALTER TABLE public.bookings
  ADD COLUMN free_stay boolean NOT NULL DEFAULT false,
  ADD COLUMN free_stay_deposit boolean NOT NULL DEFAULT false;

-- ── 2. Friends & family on a client: managers only ─────────────────────────
CREATE FUNCTION public.customers_family_managers_only()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF (TG_OP = 'INSERT' AND NEW.friends_family_at IS NOT NULL)
     OR (TG_OP = 'UPDATE' AND NEW.friends_family_at IS DISTINCT FROM OLD.friends_family_at) THEN
    IF auth.uid() IS NOT NULL AND NOT coalesce(public.current_staff_can_manage(), false) THEN
      RAISE EXCEPTION 'Only managers can change friends & family' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.customers_family_managers_only() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER trg_customers_family_managers_only
  BEFORE INSERT OR UPDATE ON public.customers
  FOR EACH ROW EXECUTE FUNCTION public.customers_family_managers_only();

-- ── 3. Free stay on a booking ──────────────────────────────────────────────
-- Managers (or the system) switch it; a booking for a friends & family client starts as one.
-- SECURITY DEFINER only to read the client's flag; it touches nothing but NEW.
CREATE FUNCTION public.bookings_free_stay()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND (NEW.free_stay IS DISTINCT FROM OLD.free_stay OR NEW.free_stay_deposit IS DISTINCT FROM OLD.free_stay_deposit)
     AND auth.uid() IS NOT NULL AND NOT coalesce(public.current_staff_can_manage(), false) THEN
    RAISE EXCEPTION 'Only managers can change a free stay' USING ERRCODE = '42501';
  END IF;

  -- A new booking, or one moved to another client, of a friends & family client.
  IF NEW.customer_id IS NOT NULL AND NOT NEW.free_stay
     AND (TG_OP = 'INSERT' OR NEW.customer_id IS DISTINCT FROM OLD.customer_id)
     AND EXISTS (SELECT 1 FROM public.customers c
                  WHERE c.id = NEW.customer_id AND c.company_id = NEW.company_id
                    AND c.friends_family_at IS NOT NULL) THEN
    NEW.free_stay := true;
  END IF;

  IF NEW.free_stay THEN
    NEW.agreed_price := 0;
    NEW.balance_invoice_reminder_enabled := false;
  ELSIF TG_OP = 'UPDATE' AND OLD.free_stay THEN
    -- Back to a paid stay: drop the 0 the free stay put there, reminders back on.
    IF NEW.agreed_price IS NOT DISTINCT FROM 0 THEN NEW.agreed_price := NULL; END IF;
    NEW.balance_invoice_reminder_enabled := true;
    NEW.free_stay_deposit := false;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.bookings_free_stay() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER trg_bookings_free_stay
  BEFORE INSERT OR UPDATE ON public.bookings
  FOR EACH ROW EXECUTE FUNCTION public.bookings_free_stay();

-- No payment request on a free stay, except a deposit.
CREATE FUNCTION public.booking_payments_free_stay()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.kind IS DISTINCT FROM 'deposit' AND EXISTS (
       SELECT 1 FROM public.bookings b
        WHERE b.id = NEW.booking_id AND b.company_id = NEW.company_id AND b.free_stay) THEN
    RAISE EXCEPTION 'free_stay' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.booking_payments_free_stay() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER trg_booking_payments_free_stay
  BEFORE INSERT ON public.booking_payments
  FOR EACH ROW EXECUTE FUNCTION public.booking_payments_free_stay();

-- ── 4. Blocked clients: a request can't be confirmed ───────────────────────
-- Same match as lib/customers/flagMatch.ts: e-mail (case-insensitive) or the last 9 digits of the
-- phone (at least 8 digits). Own company only.
CREATE FUNCTION public.booking_request_blocked_client(p_company_id uuid, p_email text, p_phone text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH k AS (
    SELECT nullif(lower(btrim(coalesce(p_email, ''))), '') AS email,
           CASE WHEN length(regexp_replace(coalesce(p_phone, ''), '\D', '', 'g')) >= 8
                THEN right(regexp_replace(p_phone, '\D', '', 'g'), 9) END AS tail
  )
  SELECT EXISTS (
    SELECT 1 FROM public.customers c, k
     WHERE c.company_id = p_company_id AND c.do_not_contact_at IS NOT NULL
       AND ((k.email IS NOT NULL AND lower(btrim(c.email)) = k.email)
         OR (k.tail IS NOT NULL AND length(regexp_replace(coalesce(c.phone, ''), '\D', '', 'g')) >= 8
             AND right(regexp_replace(c.phone, '\D', '', 'g'), 9) = k.tail))
  );
$$;

REVOKE ALL ON FUNCTION public.booking_request_blocked_client(uuid, text, text) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.booking_requests_refuse_blocked()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.status = 'confirmed' AND OLD.status IS DISTINCT FROM 'confirmed'
     AND public.booking_request_blocked_client(NEW.company_id, NEW.guest_email, NEW.guest_phone) THEN
    RAISE EXCEPTION 'blocked_client' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.booking_requests_refuse_blocked() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER trg_booking_requests_refuse_blocked
  BEFORE UPDATE OF status ON public.booking_requests
  FOR EACH ROW EXECUTE FUNCTION public.booking_requests_refuse_blocked();

-- ── 5. Merge and delete ────────────────────────────────────────────────────
CREATE FUNCTION public.merge_customers(p_from uuid, p_into uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_company uuid := public.current_staff_company_id();
  f public.customers%ROWTYPE;
  i public.customers%ROWTYPE;
  v_moved integer;
BEGIN
  IF v_company IS NULL OR NOT coalesce(public.current_staff_can_manage(), false) THEN
    RETURN jsonb_build_object('error', 'not_allowed');
  END IF;
  IF p_from IS NULL OR p_into IS NULL OR p_from = p_into THEN
    RETURN jsonb_build_object('error', 'invalid_input');
  END IF;
  SELECT * INTO f FROM public.customers WHERE id = p_from AND company_id = v_company FOR UPDATE;
  SELECT * INTO i FROM public.customers WHERE id = p_into AND company_id = v_company FOR UPDATE;
  IF f.id IS NULL OR i.id IS NULL THEN
    RETURN jsonb_build_object('error', 'not_found');
  END IF;

  UPDATE public.bookings SET customer_id = i.id
   WHERE customer_id = f.id AND company_id = v_company;
  GET DIAGNOSTICS v_moved = ROW_COUNT;

  -- Delete first: the import's unique (company, source, contact id) may move to the kept client.
  DELETE FROM public.customers WHERE id = f.id AND company_id = v_company;

  UPDATE public.customers SET
    full_name         = coalesce(nullif(btrim(i.full_name), ''), f.full_name),
    email             = coalesce(nullif(btrim(i.email), ''), f.email),
    phone             = coalesce(nullif(btrim(i.phone), ''), f.phone),
    address           = coalesce(nullif(btrim(i.address), ''), f.address),
    language          = coalesce(nullif(btrim(i.language), ''), f.language),
    company_name      = coalesce(nullif(btrim(i.company_name), ''), f.company_name),
    google_review_url = coalesce(i.google_review_url, f.google_review_url),
    staff_notes       = left(nullif(concat_ws(E'\n', nullif(btrim(i.staff_notes), ''), nullif(btrim(f.staff_notes), '')), ''), 2000),
    notes             = left(nullif(concat_ws(E'\n', nullif(btrim(i.notes), ''), nullif(btrim(f.notes), '')), ''), 2000),
    do_not_contact_at     = coalesce(i.do_not_contact_at, f.do_not_contact_at),
    do_not_contact_reason = CASE WHEN i.do_not_contact_at IS NOT NULL THEN i.do_not_contact_reason ELSE f.do_not_contact_reason END,
    marketing_opt_out_at  = coalesce(i.marketing_opt_out_at, f.marketing_opt_out_at),
    friends_family_at     = coalesce(i.friends_family_at, f.friends_family_at),
    source_type       = coalesce(i.source_type, f.source_type),
    source_contact_id = CASE WHEN i.source_type IS NULL THEN f.source_contact_id ELSE i.source_contact_id END,
    source_created_at = least(i.source_created_at, f.source_created_at),
    created_at        = least(i.created_at, f.created_at)
  WHERE id = i.id AND company_id = v_company;

  RETURN jsonb_build_object('ok', true, 'moved_bookings', v_moved);
END;
$$;

REVOKE ALL ON FUNCTION public.merge_customers(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.merge_customers(uuid, uuid) TO authenticated;

CREATE FUNCTION public.delete_customer(p_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_company uuid := public.current_staff_company_id();
BEGIN
  IF v_company IS NULL OR NOT coalesce(public.current_staff_can_manage(), false) THEN
    RETURN jsonb_build_object('error', 'not_allowed');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.customers WHERE id = p_id AND company_id = v_company) THEN
    RETURN jsonb_build_object('error', 'not_found');
  END IF;
  IF EXISTS (SELECT 1 FROM public.bookings WHERE customer_id = p_id AND company_id = v_company) THEN
    RETURN jsonb_build_object('error', 'has_bookings');
  END IF;
  DELETE FROM public.customers WHERE id = p_id AND company_id = v_company;
  RETURN jsonb_build_object('ok', true);
END;
$$;

REVOKE ALL ON FUNCTION public.delete_customer(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_customer(uuid) TO authenticated;

COMMIT;
