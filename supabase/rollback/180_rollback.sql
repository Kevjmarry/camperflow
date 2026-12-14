-- Rollback 180: back to the 179 definition of bookings_free_stay (no check on create).

BEGIN;

CREATE OR REPLACE FUNCTION public.bookings_free_stay()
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
    IF NEW.agreed_price IS NOT DISTINCT FROM 0 THEN NEW.agreed_price := NULL; END IF;
    NEW.balance_invoice_reminder_enabled := true;
    NEW.free_stay_deposit := false;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.bookings_free_stay() FROM PUBLIC, anon, authenticated;

COMMIT;
