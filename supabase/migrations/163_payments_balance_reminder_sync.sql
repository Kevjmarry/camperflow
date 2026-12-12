-- Migration 163: keep the balance-invoice reminder in step with guest payments (161/162).
-- The Operations "send balance invoice" reminder, the balance_due push (152), the booking page's
-- balance task and the guest trip status all read bookings.balance_invoice_sent. A balance or
-- pay-in-full payment request (pro forma, e-mailed to the guest) is that invoice, so:
--   * a live balance/full request (requested, partly paid or paid) marks the booking as sent;
--   * cancelling it, when no other live balance/full request is left, marks it as not sent again,
--     so the reminder comes back and the manager decides.
-- Every request is written through the payment functions (staff or the nightly job), so one
-- trigger covers both. Scoped by the request's own booking and company.
-- Rollback: supabase/rollback/163_rollback.sql

BEGIN;

CREATE OR REPLACE FUNCTION public.sync_balance_invoice_sent()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.status <> 'cancelled' THEN
    UPDATE public.bookings SET balance_invoice_sent = true
     WHERE id = NEW.booking_id AND company_id = NEW.company_id
       AND balance_invoice_sent IS DISTINCT FROM true;
  ELSIF TG_OP = 'UPDATE' AND OLD.status IS DISTINCT FROM 'cancelled' AND NOT EXISTS (
      SELECT 1 FROM public.booking_payments p
       WHERE p.booking_id = NEW.booking_id AND p.company_id = NEW.company_id AND p.id <> NEW.id
         AND p.kind IN ('balance', 'full') AND p.status <> 'cancelled') THEN
    UPDATE public.bookings SET balance_invoice_sent = false
     WHERE id = NEW.booking_id AND company_id = NEW.company_id
       AND balance_invoice_sent IS TRUE;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.sync_balance_invoice_sent() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS booking_payments_balance_sent ON public.booking_payments;
CREATE TRIGGER booking_payments_balance_sent
  AFTER INSERT OR UPDATE OF status ON public.booking_payments
  FOR EACH ROW
  WHEN (NEW.kind IN ('balance', 'full'))
  EXECUTE FUNCTION public.sync_balance_invoice_sent();

-- Requests that already exist.
UPDATE public.bookings b SET balance_invoice_sent = true
 WHERE b.balance_invoice_sent IS DISTINCT FROM true
   AND EXISTS (SELECT 1 FROM public.booking_payments p
                WHERE p.booking_id = b.id AND p.company_id = b.company_id
                  AND p.kind IN ('balance', 'full') AND p.status <> 'cancelled');

COMMIT;
