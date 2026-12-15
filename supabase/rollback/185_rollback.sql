-- Rollback 185: back to the live definitions from 180 (bookings_free_stay) and 179
-- (booking_payments_free_stay): a special arrangement is locked at 0 again and only a deposit
-- can be requested. Prices already typed in stay until the booking is next saved.

BEGIN;

CREATE OR REPLACE FUNCTION public.bookings_free_stay()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_family boolean := NEW.customer_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.customers c
     WHERE c.id = NEW.customer_id AND c.company_id = NEW.company_id
       AND c.friends_family_at IS NOT NULL);
BEGIN
  IF TG_OP = 'UPDATE'
     AND (NEW.free_stay IS DISTINCT FROM OLD.free_stay OR NEW.free_stay_deposit IS DISTINCT FROM OLD.free_stay_deposit)
     AND auth.uid() IS NOT NULL AND NOT coalesce(public.current_staff_can_manage(), false) THEN
    RAISE EXCEPTION 'Only managers can change a free stay' USING ERRCODE = '42501';
  END IF;

  -- 180: a non-manager can't create a free stay for a client who isn't friends & family.
  IF TG_OP = 'INSERT' AND NEW.free_stay AND NOT v_family
     AND auth.uid() IS NOT NULL AND NOT coalesce(public.current_staff_can_manage(), false) THEN
    NEW.free_stay := false;
    NEW.free_stay_deposit := false;
  END IF;

  -- A new booking, or one moved to another client, of a friends & family client.
  IF v_family AND NOT NEW.free_stay
     AND (TG_OP = 'INSERT' OR NEW.customer_id IS DISTINCT FROM OLD.customer_id) THEN
    NEW.free_stay := true;
  END IF;

  IF NEW.free_stay THEN
    NEW.agreed_price := 0;
    NEW.balance_invoice_reminder_enabled := false;
  ELSIF TG_OP = 'UPDATE' AND OLD.free_stay THEN
    IF NEW.agreed_price IS NOT DISTINCT FROM 0 THEN NEW.agreed_price := NULL; END IF;
    NEW.balance_invoice_reminder_enabled := true;
    NEW.free_stay_deposit := false;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.bookings_free_stay() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.booking_payments_free_stay()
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

COMMIT;
