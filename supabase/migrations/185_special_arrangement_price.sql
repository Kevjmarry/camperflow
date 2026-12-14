-- Migration 185: "free stay" becomes "special arrangement". Agreed with Kevin 2026-12-14.
--   * A friends & family booking still starts at 0 (when it becomes a special arrangement).
--   * After that a manager may type in a (reduced) price. Only managers change the price of a
--     special arrangement; other staff are refused.
--   * A manager may add payment requests of any kind by hand (e.g. cash received). Nothing goes
--     out by itself: the nightly job and the automatic requests on approval still skip these
--     bookings (app code), and without a signed-in manager only a deposit can be requested.
-- Same two functions as 180 / 179 with those rules; nothing else changes.
-- Rollback: supabase/rollback/185_rollback.sql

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
  v_manager boolean := auth.uid() IS NULL OR coalesce(public.current_staff_can_manage(), false);
BEGIN
  IF TG_OP = 'UPDATE'
     AND (NEW.free_stay IS DISTINCT FROM OLD.free_stay OR NEW.free_stay_deposit IS DISTINCT FROM OLD.free_stay_deposit)
     AND NOT v_manager THEN
    RAISE EXCEPTION 'Only managers can change a free stay' USING ERRCODE = '42501';
  END IF;

  -- 180: a non-manager can't create a free stay for a client who isn't friends & family.
  IF TG_OP = 'INSERT' AND NEW.free_stay AND NOT v_family AND NOT v_manager THEN
    NEW.free_stay := false;
    NEW.free_stay_deposit := false;
  END IF;

  -- A new booking, or one moved to another client, of a friends & family client.
  IF v_family AND NOT NEW.free_stay
     AND (TG_OP = 'INSERT' OR NEW.customer_id IS DISTINCT FROM OLD.customer_id) THEN
    NEW.free_stay := true;
  END IF;

  IF NEW.free_stay THEN
    IF TG_OP = 'INSERT' OR NOT OLD.free_stay THEN
      -- 185: starts at 0 when it becomes a special arrangement.
      NEW.agreed_price := 0;
    ELSIF NEW.agreed_price IS DISTINCT FROM OLD.agreed_price AND NOT v_manager THEN
      -- 185: afterwards only a manager sets the (reduced) price.
      RAISE EXCEPTION 'Only managers can change the price of a special arrangement' USING ERRCODE = '42501';
    END IF;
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

-- 185: on a special arrangement a signed-in manager may add any request (e.g. cash received);
-- anyone else (other staff, the nightly job) still only a deposit.
CREATE OR REPLACE FUNCTION public.booking_payments_free_stay()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.kind IS DISTINCT FROM 'deposit'
     AND NOT (auth.uid() IS NOT NULL AND coalesce(public.current_staff_can_manage(), false))
     AND EXISTS (
       SELECT 1 FROM public.bookings b
        WHERE b.id = NEW.booking_id AND b.company_id = NEW.company_id AND b.free_stay) THEN
    RAISE EXCEPTION 'free_stay' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.booking_payments_free_stay() FROM PUBLIC, anon, authenticated;

COMMIT;
