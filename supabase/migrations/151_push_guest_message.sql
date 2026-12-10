-- Migration 151: push notification "Guest sent a message"
--
-- New staff type (company on/off, audience and personal mute work as in 102):
--   guest_message  instantly when a guest sends a message from the guest Help page
--                  (public.guest_feedback, migration 049)                        admins, managers
--
-- The message text is NOT put in the push (it would show on a lock screen); the push names the
-- booking, vehicle and guest and opens the client's profile (messages are listed there), or the
-- booking when it has no client. The e-mail to the company is unchanged.
-- The booking is looked up by number within the message's own company only. Any error is only
-- logged, so a guest's message is never blocked. No service-role key; nothing new is callable
-- by anon or authenticated. push_still_relevant is unchanged (ELSE true).
--
-- Rollback: supabase/rollback/151_rollback.sql

BEGIN;

INSERT INTO public.notification_types (key, default_enabled, default_audience, sort_order) VALUES
  ('guest_message', true, ARRAY['admins','managers'], 120)
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION public.push_on_guest_message()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_b record;
BEGIN
  BEGIN
    IF NEW.company_id IS NULL THEN
      RETURN NULL;
    END IF;
    SELECT b.id, b.booking_number, b.customer_name, b.customer_id,
           (SELECT v.name FROM public.vehicles v WHERE v.id = b.vehicle_id AND v.company_id = b.company_id) AS vehicle_name
    INTO v_b
    FROM public.bookings b
    WHERE b.booking_number = NEW.booking_code AND b.company_id = NEW.company_id
    LIMIT 1;
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;

    IF public.push_enqueue(
         NEW.company_id, 'guest_message', 'guest_message:' || NEW.id,
         jsonb_build_object(
           'feedback_id', NEW.id,
           'booking_id', v_b.id,
           'booking_number', v_b.booking_number,
           'customer_name', v_b.customer_name,
           'vehicle_name', v_b.vehicle_name,
           'path', CASE WHEN v_b.customer_id IS NOT NULL
                        THEN '/staff/customers/' || v_b.customer_id
                        ELSE '/staff/bookings/' || v_b.id END
         )) > 0 THEN
      PERFORM public.push_wake_delivery();
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'push_on_guest_message failed: %', SQLERRM;
  END;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.push_on_guest_message() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_push_on_guest_message ON public.guest_feedback;
CREATE TRIGGER trg_push_on_guest_message
  AFTER INSERT ON public.guest_feedback
  FOR EACH ROW
  EXECUTE FUNCTION public.push_on_guest_message();

COMMIT;
