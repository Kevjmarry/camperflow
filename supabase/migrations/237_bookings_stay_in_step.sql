-- 237: Bookings and everything made from them stay in step, approved by Kevin 2026-12-31.
--
-- Found by the "undo" audit after the Ducato case (236). All changes are scoped to the row's own
-- company; no new policies, nothing new for anon, no service-role key.
--
-- A. Money
--   A1. bookings_free_stay_cancel_payments: when a booking becomes a special arrangement, its unpaid
--       requests made for the normal price are cancelled (a requested deposit stays only when the
--       arrangement asks for one, free_stay_deposit). Part-paid ones stay for staff to settle.
--   A2. get_guest_payments (live definition from 230): on a cancelled booking nothing is open:
--       no bank details (no QR), no card, and 'booking_cancelled' tells the guest page.
-- C. Dates
--   C1. An approved request no longer holds dates by itself: its booking does (moved, re-dated,
--       draft or deleted bookings left phantom days). Text patches of the live
--       get_widget_request_options and submit_booking_request; the request overlap rule
--       booking_requests_no_overlap now covers waiting requests only.
--   C2. confirm_booking_request also checks the exact times (as the double-booking guard 134 does)
--       and blocked dates (closed dates, iCal), answering 'dates_taken' instead of a server error.
--       confirm_instant_request: a time clash is recorded as instant_issue 'dates_taken' (paid,
--       staff refund) instead of rolling the whole payment step back.
-- D. Messages
--   D1. guest_push_still_relevant (live definition from 127): "pickup / return tomorrow" pushes go
--       only if the booking's date is still tomorrow (company time zone, demo clock aware).
--   D2. push_still_relevant: a staff "payment overdue" push goes only if the request is still open
--       on a live booking (text patch, ELSE true kept for the rest).
--   D3. bookings_reset_pickup_reminder: moving the pickup to another day lets the pickup reminder
--       e-mail go again for the new date.
-- E. Un-cancel: a booking set back from cancelled to active puts its request back to confirmed
--    (its discount and returning-guest uses count again, as before the cancel).
-- B. Prices: booking_extras.stay_units = the nights/days a line was priced for, so a longer or
--    shorter stay re-prices it (app: lib/booking/bookingExtras.ts). NULL on lines saved before 237.
-- F. Tidy: confirmed requests whose booking is gone or cancelled, also past ones (236 tidied only
--    upcoming ones), so they stop counting against discount-code and returning-guest limits.
-- Rollback: supabase/rollback/237_rollback.sql

BEGIN;

-- ── B. Stay length on booking lines ──────────────────────────────────────────
ALTER TABLE public.booking_extras ADD COLUMN IF NOT EXISTS stay_units integer CHECK (stay_units IS NULL OR stay_units >= 0);

-- ── A1. Special arrangement cancels unpaid normal-price requests ────────────
CREATE OR REPLACE FUNCTION public.bookings_free_stay_cancel_payments()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.free_stay AND NOT coalesce(OLD.free_stay, false) THEN
    UPDATE public.booking_payments p
       SET status = 'cancelled', cancelled_at = now()
     WHERE p.booking_id = NEW.id AND p.company_id = NEW.company_id
       AND p.status = 'requested' AND p.paid_amount = 0
       AND (p.kind <> 'deposit' OR NOT coalesce(NEW.free_stay_deposit, false));
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.bookings_free_stay_cancel_payments() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_bookings_free_stay_cancel_payments ON public.bookings;
CREATE TRIGGER trg_bookings_free_stay_cancel_payments
  AFTER UPDATE OF free_stay ON public.bookings
  FOR EACH ROW EXECUTE FUNCTION public.bookings_free_stay_cancel_payments();

-- ── A2. Guest payments: nothing open on a cancelled booking ─────────────────
-- Live definition from 230_audit_db_fixes.sql; changed: bank, card, booking_cancelled.
CREATE OR REPLACE FUNCTION public.get_guest_payments(p_code text, p_token uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'reference', b.booking_number,
    'bank', CASE WHEN cs.payments_enabled AND b.status <> 'cancelled' THEN jsonb_build_object(
      'iban', cs.payment_iban, 'bic', cs.payment_bic,
      'name', coalesce(nullif(cs.payment_account_name, ''), cs.name)) END,
    'own_invoice', coalesce(cs.payment_own_invoice, false),
    'card', CASE WHEN cs.payments_enabled AND cs.payment_card_enabled AND c.stripe_connect_status = 'active'
                      AND b.status <> 'cancelled'
                 THEN cs.payment_card_scope END,
    'booking_cancelled', b.status = 'cancelled',
    'deposit', CASE WHEN cs.deposit_method <> 'none' THEN jsonb_build_object(
      'method', cs.deposit_method,
      -- [230] as staff see it: none on a special arrangement unless asked for; foreign-guest deposit.
      'amount', CASE WHEN b.free_stay AND NOT coalesce(b.free_stay_deposit, false) THEN 0
                     ELSE public.deposit_for_country(coalesce(v.deposit_amount, cs.deposit_amount), cs.deposit_foreign_amount,
                                                     cs.deposit_home_countries, br.country) END,
      'currency', coalesce(cs.booking_currency, 'EUR')) END,
    'payments', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'id', p.id, 'number', p.number, 'kind', p.kind, 'method', p.method,
               'amount', p.amount, 'currency', p.currency, 'due_date', p.due_date,
               'status', p.status, 'paid_amount', p.paid_amount,
               'invoice_sent', p.invoice_status = 'sent', 'refund_status', p.refund_status,
               'refunded_amount', p.refunded_amount)
             ORDER BY p.created_at)
        FROM public.booking_payments p
       WHERE p.booking_id = b.id AND p.company_id = b.company_id AND p.status <> 'cancelled'), '[]'::jsonb))
  FROM public.bookings b
  JOIN public.companies c ON c.id = b.company_id
  LEFT JOIN public.company_settings cs ON cs.id = b.company_id
  LEFT JOIN public.vehicles v ON v.id = b.vehicle_id AND v.company_id = b.company_id
  LEFT JOIN public.booking_renters br ON br.booking_id = b.id AND br.company_id = b.company_id
  WHERE b.booking_number = p_code
    AND p_token IS NOT NULL
    AND b.guest_access_token = p_token
$$;
REVOKE ALL ON FUNCTION public.get_guest_payments(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_guest_payments(text, uuid) TO anon, authenticated;

-- ── C1 (rule). Only waiting requests block each other's dates ───────────────
ALTER TABLE public.booking_requests DROP CONSTRAINT IF EXISTS booking_requests_no_overlap;
ALTER TABLE public.booking_requests ADD CONSTRAINT booking_requests_no_overlap EXCLUDE USING gist (
  vehicle_id WITH =,
  daterange(pickup_date, return_date, '[)') WITH &&
) WHERE (status = 'pending');

-- ── Text patches of live definitions (C1, C2, D2): exact number of matches each ─
-- Same method as 230; privileges are kept by the replace. Functions are found by name (one each).
DO $do$
DECLARE
  item record;
  fn   oid;
  def  text;
  n    int;
BEGIN
  FOR item IN
    SELECT * FROM (VALUES
      (1, 'get_widget_request_options', 1,
       $a$r.status = 'confirmed' OR (r.status = 'pending' AND r.expires_at > now())$a$,
       $r$r.status = 'pending' AND r.expires_at > now() /* [237] an approved request's booking holds its dates */$r$),
      (2, 'submit_booking_request', 1,
       $a$r.status IN ('pending', 'confirmed')$a$,
       $r$r.status = 'pending' /* [237] an approved request's booking holds its dates */$r$),
      (3, 'confirm_booking_request', 1,
       $a$v_number := 'BK-'$a$,
       $r$IF EXISTS (SELECT 1 FROM public.bookings b2 WHERE b2.company_id = v_req.company_id AND b2.vehicle_id = v_req.vehicle_id AND b2.status NOT IN ('draft', 'cancelled') AND tstzrange(b2.pickup_at, b2.return_at, '[)') && tstzrange(v_pickup_at, v_return_at, '[)'))
     OR EXISTS (SELECT 1 FROM public.vehicle_blocks k WHERE k.company_id = v_req.company_id AND k.vehicle_id = v_req.vehicle_id AND daterange((k.start_at AT TIME ZONE v_tz)::date, ((k.end_at - interval '1 microsecond') AT TIME ZONE v_tz)::date + 1, '[)') && daterange(v_req.pickup_date, v_req.return_date, '[)')) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'dates_taken'); /* [237] exact times + blocked dates */
  END IF;
  v_number := 'BK-'$r$),
      (4, 'confirm_instant_request', 1,
       $a$RAISE;$a$,
       $r$IF SQLSTATE = '23P01' THEN /* [237] time clash: keep the payment step, staff refund */
      UPDATE public.booking_requests SET instant_issue = 'dates_taken' WHERE id = v_req.id;
      RETURN jsonb_build_object('ok', false, 'error', 'dates_taken');
    END IF;
    RAISE;$r$),
      (5, 'push_still_relevant', 1,
       $a$ELSE true$a$,
       $r$WHEN p_type = 'payment_overdue' THEN EXISTS ( /* [237] still open on a live booking */
      SELECT 1 FROM public.booking_payments bp
      JOIN public.bookings bk ON bk.id = bp.booking_id AND bk.company_id = bp.company_id
      WHERE bp.id = (p_payload->>'payment_id')::uuid
        AND bp.status IN ('requested', 'partly_paid')
        AND bk.status IN ('confirmed', 'on_rent'))
    ELSE true$r$)
    ) AS t(step, fname, expected, anchor, repl)
    ORDER BY step
  LOOP
    SELECT CASE WHEN count(*) = 1 THEN min(p.oid) END INTO fn
      FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
     WHERE ns.nspname = 'public' AND p.proname = item.fname;
    IF fn IS NULL THEN
      RAISE EXCEPTION '237: expected exactly one public.% function', item.fname;
    END IF;
    def := pg_get_functiondef(fn);
    IF position('[237]' IN def) > 0 THEN
      RAISE EXCEPTION '237: % already has the [237] change', item.fname;
    END IF;
    n := (length(def) - length(replace(def, item.anchor, ''))) / length(item.anchor);
    IF n <> item.expected THEN
      RAISE EXCEPTION '237: % expected % match(es) of the anchor, found %; the live definition differs', item.fname, item.expected, n;
    END IF;
    EXECUTE replace(def, item.anchor, item.repl);
  END LOOP;
END
$do$;

-- ── D1. Guest "tomorrow" pushes only while it is still tomorrow ─────────────
-- Live definition from 127_guest_push.sql; changed: the pickup / return day check.
CREATE OR REPLACE FUNCTION public.guest_push_still_relevant(p_type text, p_booking_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER -- [237] company_tz is not callable by staff roles; nobody may call this (REVOKE)
SET search_path = public
AS $$
  SELECT CASE
    WHEN p_type = 'guest_checkin_reminder' THEN EXISTS (
      SELECT 1 FROM public.bookings b
      WHERE b.id = p_booking_id AND b.status = 'confirmed'
        AND NOT EXISTS (SELECT 1 FROM public.booking_renters br
                         WHERE br.booking_id = b.id AND br.submitted_at IS NOT NULL))
    WHEN p_type = 'guest_pickup_tomorrow' THEN EXISTS (
      SELECT 1 FROM public.bookings b
      WHERE b.id = p_booking_id AND b.status = 'confirmed'
        AND (b.pickup_at AT TIME ZONE public.company_tz(b.company_id))::date
            = (public.get_company_now(b.company_id) AT TIME ZONE public.company_tz(b.company_id))::date + 1)
    WHEN p_type = 'guest_return_tomorrow' THEN EXISTS (
      SELECT 1 FROM public.bookings b
      WHERE b.id = p_booking_id AND b.status IN ('confirmed','on_rent','completed')
        AND (b.return_at AT TIME ZONE public.company_tz(b.company_id))::date
            = (public.get_company_now(b.company_id) AT TIME ZONE public.company_tz(b.company_id))::date + 1)
    WHEN p_type = 'guest_staff_reply' THEN EXISTS (
      SELECT 1 FROM public.bookings b WHERE b.id = p_booking_id AND b.status IN ('confirmed','on_rent','completed'))
    ELSE true
  END
$$;
REVOKE ALL ON FUNCTION public.guest_push_still_relevant(text, uuid) FROM PUBLIC, anon, authenticated;

-- ── D3. A moved pickup gets its reminder e-mail again ───────────────────────
CREATE OR REPLACE FUNCTION public.bookings_reset_pickup_reminder()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER -- company_tz is not callable by staff roles
SET search_path = public
AS $$
BEGIN
  IF NEW.pickup_reminder_sent_at IS NOT NULL
     AND (NEW.pickup_at AT TIME ZONE public.company_tz(NEW.company_id))::date
         IS DISTINCT FROM (OLD.pickup_at AT TIME ZONE public.company_tz(OLD.company_id))::date THEN
    NEW.pickup_reminder_sent_at := NULL;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.bookings_reset_pickup_reminder() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_bookings_reset_pickup_reminder ON public.bookings;
CREATE TRIGGER trg_bookings_reset_pickup_reminder
  BEFORE UPDATE OF pickup_at ON public.bookings
  FOR EACH ROW EXECUTE FUNCTION public.bookings_reset_pickup_reminder();

-- ── E. Un-cancel puts the request back ──────────────────────────────────────
CREATE OR REPLACE FUNCTION public.bookings_uncancel_request()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF OLD.status = 'cancelled'::booking_status AND NEW.status NOT IN ('cancelled', 'draft') THEN
    UPDATE public.booking_requests r
       SET status = 'confirmed'
     WHERE r.booking_id = NEW.id
       AND r.company_id = NEW.company_id
       AND r.status = 'cancelled';
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.bookings_uncancel_request() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_bookings_uncancel_request ON public.bookings;
CREATE TRIGGER trg_bookings_uncancel_request
  AFTER UPDATE OF status ON public.bookings
  FOR EACH ROW EXECUTE FUNCTION public.bookings_uncancel_request();

-- ── F. Tidy all leftovers (past ones too) ───────────────────────────────────
UPDATE public.booking_requests r
   SET status = 'cancelled'
 WHERE r.status = 'confirmed'
   AND (r.booking_id IS NULL
        OR EXISTS (SELECT 1 FROM public.bookings b
                    WHERE b.id = r.booking_id AND b.company_id = r.company_id
                      AND b.status = 'cancelled'::booking_status));

COMMIT;
