-- 145: "Don't rent / don't contact" flag on a client (customers page, item #7).
--   customers.do_not_contact_at      when a manager flagged the client (NULL = not flagged)
--   customers.do_not_contact_reason  staff-only reason, max 500 chars
-- Existing customers RLS covers the new columns (same row, same company). Only managers
-- (admin or can_manage) may set, change or clear the flag: a trigger refuses it for others.

BEGIN;

ALTER TABLE public.customers
  ADD COLUMN do_not_contact_at timestamptz,
  ADD COLUMN do_not_contact_reason text
    CHECK (do_not_contact_reason IS NULL OR char_length(do_not_contact_reason) <= 500);

CREATE FUNCTION public.customers_flag_managers_only()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF (TG_OP = 'INSERT' AND (NEW.do_not_contact_at IS NOT NULL OR NEW.do_not_contact_reason IS NOT NULL))
     OR (TG_OP = 'UPDATE' AND (NEW.do_not_contact_at IS DISTINCT FROM OLD.do_not_contact_at
                               OR NEW.do_not_contact_reason IS DISTINCT FROM OLD.do_not_contact_reason)) THEN
    IF NOT coalesce(public.current_staff_can_manage(), false) THEN
      RAISE EXCEPTION 'Only managers can change the do-not-contact flag' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.customers_flag_managers_only() FROM PUBLIC, anon;

CREATE TRIGGER trg_customers_flag_managers_only
  BEFORE INSERT OR UPDATE ON public.customers
  FOR EACH ROW EXECUTE FUNCTION public.customers_flag_managers_only();

COMMIT;
