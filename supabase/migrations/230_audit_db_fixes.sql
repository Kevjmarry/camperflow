-- 230: database fixes from the full-app audit (Kevin 2026-12-27; each finding checked in code first).
--
-- 1. Discounts on widget requests: the amount the widget API sends (p_amount) is no longer stored
--    as it is. apply_request_discount, apply_request_discounts and apply_rebook_discount now store
--    at most what the attached discount(s) can take off, worked out in the database by the new
--    helper request_discount_cap(request, discount ids, extra %):
--      - fixed-amount discounts: at most their value (sum of the values when they add up);
--      - % discounts (and the returning-guest %): at most that % of the price before discounts.
--        The request keeps its estimate after discounts (estimated_total = E), so the price before
--        is E + discount, and "discount <= A + P% of (E + discount)" gives
--        discount <= (A + P% of E) / (1 - P%). P is capped at 95 % for the sum (each % is <= 50).
--      - 'add' mode with a cap (discount_stack_max_percent = M): also <= M% of (E + discount).
--      - 1 cent of rounding room. No estimate (company shows no prices): only fixed amounts count.
--    Same signatures, grants and behaviour otherwise (patched in their live definitions: one exact
--    match each, else nothing changes).
-- 2. apply_request_voucher: wrong codes are counted and limited exactly like check_voucher_code
--    (182): voucher_code_failures, 10 per visitor / 100 per company in 15 minutes, then
--    'rate_limited'. So codes can't be guessed through this function either.
-- 3. recompute_vehicle_readiness(uuid), ensure_cleaning_checklist_for_booking(uuid) and
--    ensure_mechanical_checklist_for_booking(uuid) stay callable by logged-in users (their
--    triggers need it, 089/090) but now refuse a van / booking of another company:
--    "IF auth.uid() IS NOT NULL AND the row belongs to another company THEN not_allowed". Their
--    bodies are not in the repo, so they are not rewritten: the guard is put right after the first
--    BEGIN of the live body (the parameter name is read from the function itself). Triggers run
--    with the acting staff member (same company); cron / server / guests (no user) are allowed; a
--    van / booking that no longer exists (cascade delete) is allowed, as before.
-- 4. set_company_connect: NOT changed. /api/staff/payments/connect (GET) sets 'active' with the
--    manager's own session after asking Stripe; limiting 'active' to the service role would break
--    it. The route has to change first.
-- 5. bookings: a van and a client must belong to the booking's own company (new trigger
--    bookings_same_company: 'vehicle_other_company' / 'customer_other_company'). The demo reset
--    (demo_restore) only writes Alpine rows, so it keeps working.
-- 6. vouchers: only managers / admins read voucher rows (the codes are money). Other staff still
--    see voucher payments on bookings (booking_payments has no code).
-- 7. get_guest_payments: the deposit shown to guests follows the staff rule (lib/payments/server.ts):
--    0 on a special arrangement (free stay) unless the deposit is asked for (free_stay_deposit),
--    and the foreign-guest deposit (192) when the renter's check-in country is known and outside
--    the company's home countries: deposit_for_country() mirrors lib/payments/country.ts.
-- 8. get_guest_card_checkout: no card checkout for a payment requested in cash.
-- 9. Online check-in: also locked once the trip started or ended (on rent / completed) or a
--    signed contract exists. guest_get_checkin also returns lock_reason
--    ('cancelled' | 'past' | 'started' | 'verified', NULL when open).
-- 10. update_payment 'received': refused when the payment is already paid ('already_paid') or the
--    amount is more than what is left to pay ('over_remaining').
-- 11. Paid twice by card: payment_system_mark 'card_paid' on a payment that is already paid (or
--    cancelled) no longer ignores the money. It records a new paid card row (kind 'custom', or
--    'deposit' for a deposit) with refund_status 'to_refund' and the note "Paid twice by card -
--    refund", and returns that row (its id differs from the payment's: the webhook's sign to tell
--    staff). Once per Stripe payment (p_ref). Staff can mark it refunded (update_payment), and a
--    Stripe refund marks it refunded ('card_refunded'). voucher_system_card_paid: a card payment
--    for a voucher that is no longer waiting for payment puts "Paid twice by card - refund ..." in
--    the voucher's note and returns overpaid = true (once per p_ref) instead of 'not_pending'.
-- 12. Instant booking: the date hold is 35 minutes (the Stripe page expires after 31), and
--    confirm_instant_request also refuses dates blocked on the van (vehicle_blocks), as
--    submit_booking_request does ('dates_taken').
-- 13. New get_guest_company_contacts(code, token): the company's address and phones for a guest
--    of one booking only (secret token or co-driver link, as get_guest_booking). Migration 231
--    then takes those columns away from anon, once the app that uses this function is live.
-- 14. get_guest_trip_info also returns 'vehicle_name' (the booking's van, own company; NULL when
--    none), so guest pages need no anon read of vehicles.
--
-- Every changed function body has the marker [230]. No service-role key. Text patches use
-- single-line anchors that must be found an exact number of times, otherwise nothing changes.
-- Rollback: supabase/rollback/230_rollback.sql
--
-- ── PRE-CHECK (run first) ───────────────────────────────────────────────────
--   -- a) nothing from 230 yet: must return no rows
--   SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
--    WHERE n.nspname = 'public' AND p.prokind = 'f' AND pg_get_functiondef(p.oid) LIKE '%[230]%';
--   -- b) the anchors are there: every row must say true
--   SELECT 'apply_request_discount' AS fn, pg_get_functiondef('public.apply_request_discount(uuid, uuid, uuid, numeric, text)'::regprocedure) LIKE '%discount_amount = round(p_amount, 2)%' AS ok
--   UNION ALL SELECT 'apply_request_discounts', pg_get_functiondef('public.apply_request_discounts(uuid, uuid, uuid[], numeric, text)'::regprocedure) LIKE '%discount_amount = round(p_amount, 2)%'
--   UNION ALL SELECT 'apply_rebook_discount', pg_get_functiondef('public.apply_rebook_discount(uuid, uuid, uuid, numeric)'::regprocedure) LIKE '%discount_amount = round(p_amount, 2)%'
--   UNION ALL SELECT 'guest_save_checkin', pg_get_functiondef('public.guest_save_checkin(text, uuid, jsonb, jsonb)'::regprocedure) LIKE '%IF v_b.status = ''cancelled'' OR v_b.return_at < public.get_company_now(v_b.company_id)%'
--   UNION ALL SELECT 'start_instant_request', pg_get_functiondef('public.start_instant_request(uuid, uuid, numeric, numeric)'::regprocedure) LIKE '%now() + interval ''30 minutes''%'
--   UNION ALL SELECT 'confirm_instant_request', pg_get_functiondef('public.confirm_instant_request(uuid, uuid, numeric, numeric, text, text)'::regprocedure) LIKE '%-- Still free? (The hold may have run out while the guest paid.)%'
--   UNION ALL SELECT 'get_guest_trip_info', pg_get_functiondef('public.get_guest_trip_info(text, uuid)'::regprocedure) LIKE '%''access'', CASE WHEN b.guest_access_token = p_token THEN ''owner'' ELSE ''group'' END,%'
--   UNION ALL SELECT p.proname::text, p.prolang = (SELECT oid FROM pg_language WHERE lanname = 'plpgsql')
--     FROM pg_proc p WHERE p.oid IN ('public.recompute_vehicle_readiness(uuid)'::regprocedure,
--       'public.ensure_cleaning_checklist_for_booking(uuid)'::regprocedure, 'public.ensure_mechanical_checklist_for_booking(uuid)'::regprocedure);
--   -- c) bookings whose van or client is from another company (the new trigger refuses such
--   --    writes; existing rows are only refused when their van / client is changed): expect none
--   SELECT b.id, b.company_id, b.booking_number FROM public.bookings b
--    WHERE EXISTS (SELECT 1 FROM public.vehicles v WHERE v.id = b.vehicle_id AND v.company_id <> b.company_id)
--       OR EXISTS (SELECT 1 FROM public.customers c WHERE c.id = b.customer_id AND c.company_id <> b.company_id);
--   -- d) payments already recorded above their amount (update_payment now refuses that): information only
--   SELECT id, company_id, number, amount, paid_amount FROM public.booking_payments WHERE paid_amount > amount;
--
-- ── POST-CHECK (run after) ──────────────────────────────────────────────────
--   -- a) 20 changed / new functions carry the marker: expect 20 rows, all true
--   SELECT f, position('[230]' IN pg_get_functiondef(f::regprocedure)) > 0 AS has_230 FROM unnest(ARRAY[
--     'public.apply_request_discount(uuid, uuid, uuid, numeric, text)', 'public.apply_request_discounts(uuid, uuid, uuid[], numeric, text)',
--     'public.apply_rebook_discount(uuid, uuid, uuid, numeric)', 'public.request_discount_cap(uuid, uuid[], numeric)',
--     'public.apply_request_voucher(uuid, uuid, text, numeric)', 'public.recompute_vehicle_readiness(uuid)',
--     'public.ensure_cleaning_checklist_for_booking(uuid)', 'public.ensure_mechanical_checklist_for_booking(uuid)',
--     'public.bookings_same_company()', 'public.deposit_for_country(numeric, numeric, text[], text)',
--     'public.get_guest_payments(text, uuid)', 'public.get_guest_card_checkout(text, uuid, uuid)',
--     'public.guest_get_checkin(text, uuid)', 'public.guest_save_checkin(text, uuid, jsonb, jsonb)',
--     'public.update_payment(uuid, text, numeric, date, text, text)', 'public.payment_system_mark(uuid, text, numeric, text)',
--     'public.voucher_system_card_paid(uuid, uuid, numeric, text, text)', 'public.start_instant_request(uuid, uuid, numeric, numeric)',
--     'public.confirm_instant_request(uuid, uuid, numeric, numeric, text, text)', 'public.get_guest_trip_info(text, uuid)']) AS f;
--   -- (also new, no marker needed: country_iso_code(text), get_guest_company_contacts(text, uuid))
--   -- b) trigger, policy: expect 1 / one policy "Managers read own company vouchers"
--   SELECT count(*) FROM pg_trigger WHERE tgname = 'bookings_same_company' AND tgrelid = 'public.bookings'::regclass;
--   SELECT policyname, qual FROM pg_policies WHERE schemaname = 'public' AND tablename = 'vouchers';
--   -- c) privileges: anon may call only the guest / widget functions (apply_*, get_guest_*, guest_*_checkin, start_instant_request)
--   SELECT p.oid::regprocedure, has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
--          has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authed
--     FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
--    WHERE n.nspname = 'public' AND pg_get_functiondef(p.oid) LIKE '%[230]%' ORDER BY 1;
--   -- d) the guest deposit helper: expect 1000, 1500, 1000, 1000
--   SELECT public.deposit_for_country(1000, 1500, ARRAY['SK','CZ'], 'Slovensko'),
--          public.deposit_for_country(1000, 1500, ARRAY['SK','CZ'], 'Germany'),
--          public.deposit_for_country(1000, 1500, ARRAY['SK','CZ'], 'Atlantis'),
--          public.deposit_for_country(1000, NULL, ARRAY['SK'], 'Germany');

BEGIN;

-- ── 1. Discount amounts capped on the server ─────────────────────────────────
-- At most what the given discounts (+ an extra %, e.g. the returning-guest one) can take off the
-- request's price. See the header for the formula. Internal: called by the three functions below.
CREATE OR REPLACE FUNCTION public.request_discount_cap(p_request_id uuid, p_discount_ids uuid[], p_extra_percent numeric)
RETURNS numeric
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  -- [230] server-side cap for booking_requests.discount_amount
  WITH r AS (
    SELECT q.id, q.company_id, coalesce(q.estimated_total, 0) AS est
      FROM public.booking_requests q WHERE q.id = p_request_id
  ), d AS (
    SELECT coalesce(sum(x.value) FILTER (WHERE x.value_type = 'percent'), 0) AS pct,
           coalesce(sum(x.value) FILTER (WHERE x.value_type = 'amount'), 0)  AS amt
      FROM public.discounts x JOIN r ON x.company_id = r.company_id
     WHERE x.id = ANY (coalesce(p_discount_ids, '{}'::uuid[]))
  ), v AS (
    SELECT r.est, d.amt, least(d.pct + greatest(coalesce(p_extra_percent, 0), 0), 95) AS pct,
           (SELECT CASE WHEN s.discount_stack_mode = 'add' THEN s.discount_stack_max_percent END
              FROM public.company_settings s WHERE s.id = r.company_id) AS stack_max
      FROM r, d
  )
  SELECT least(
           ceil((v.amt + v.est * v.pct / 100) / (1 - v.pct / 100) * 100) / 100 + 0.01,
           CASE WHEN v.stack_max IS NOT NULL
                THEN ceil(v.est * least(v.stack_max, 95) / (100 - least(v.stack_max, 95)) * 100) / 100 + 0.01 END)
    FROM v
$$;
REVOKE ALL ON FUNCTION public.request_discount_cap(uuid, uuid[], numeric) FROM PUBLIC, anon, authenticated;

-- ── Text patches of live definitions (1, 9, 12, 14): exact number of matches each ─
-- Same method as 193 / 204 / 206 / 229; privileges are kept by the replace.
DO $do$
DECLARE
  item record;
  def  text;
  n    int;
BEGIN
  FOR item IN
    SELECT * FROM (VALUES
      (1, 'public.apply_request_discount(uuid, uuid, uuid, numeric, text)', 1,
       $a$discount_amount = round(p_amount, 2)$a$,
       $r$discount_amount = round(least(p_amount, public.request_discount_cap(v_r.id, ARRAY[v_d.id], NULL)), 2) /* [230] at most what this discount can take off */$r$),
      (2, 'public.apply_request_discounts(uuid, uuid, uuid[], numeric, text)', 1,
       $a$discount_amount = round(p_amount, 2)$a$,
       $r$discount_amount = round(least(p_amount, public.request_discount_cap(v_r.id, v_ids, public.rebook_percent(v_r.rebook_booking_id))), 2) /* [230] at most what these discounts can take off */$r$),
      (3, 'public.apply_rebook_discount(uuid, uuid, uuid, numeric)', 1,
       $a$discount_amount = round(p_amount, 2)$a$,
       $r$discount_amount = round(least(p_amount, public.request_discount_cap(v_r.id, '{}'::uuid[], public.rebook_percent(v_b.id))), 2) /* [230] at most the returning-guest % */$r$),
      (4, 'public.guest_save_checkin(text, uuid, jsonb, jsonb)', 1,
       $a$IF v_b.status = 'cancelled' OR v_b.return_at < public.get_company_now(v_b.company_id)$a$,
       $r$IF v_b.status IN ('cancelled', 'on_rent', 'completed') OR EXISTS (SELECT 1 FROM public.contracts k WHERE k.booking_id = v_b.id AND k.status = 'signed') /* [230] trip started / signed contract */ OR v_b.return_at < public.get_company_now(v_b.company_id)$r$),
      (5, 'public.start_instant_request(uuid, uuid, numeric, numeric)', 2,
       $a$now() + interval '30 minutes'$a$,
       $r$now() + interval '35 minutes' /* [230] Stripe page expires after 31 */$r$),
      (6, 'public.confirm_instant_request(uuid, uuid, numeric, numeric, text, text)', 1,
       $a$-- Still free? (The hold may have run out while the guest paid.)$a$,
       '-- [230] Dates blocked on the van (closed dates, iCal import) while the guest paid: taken too, as in submit_booking_request.'
       || E'\n  IF EXISTS ('
       || E'\n    SELECT 1 FROM public.vehicle_blocks k'
       || E'\n     WHERE k.company_id = v_req.company_id AND k.vehicle_id = v_req.vehicle_id'
       || E'\n       AND daterange((k.start_at AT TIME ZONE v_tz)::date,'
       || E'\n                     ((k.end_at - interval ''1 microsecond'') AT TIME ZONE v_tz)::date + 1, ''[)'')'
       || E'\n           && daterange(v_req.pickup_date, v_req.return_date, ''[)'')'
       || E'\n  ) THEN'
       || E'\n    UPDATE public.booking_requests SET instant_issue = ''dates_taken'' WHERE id = v_req.id;'
       || E'\n    RETURN jsonb_build_object(''ok'', false, ''error'', ''dates_taken'');'
       || E'\n  END IF;'
       || E'\n  -- Still free? (The hold may have run out while the guest paid.)'),
      (7, 'public.get_guest_trip_info(text, uuid)', 1,
       $a$'access', CASE WHEN b.guest_access_token = p_token THEN 'owner' ELSE 'group' END,$a$,
       $r$'vehicle_name', (SELECT vh.name FROM public.vehicles vh WHERE vh.id = b.vehicle_id AND vh.company_id = b.company_id) /* [230] */, 'access', CASE WHEN b.guest_access_token = p_token THEN 'owner' ELSE 'group' END,$r$)
    ) AS t(step, fn, expected, anchor, repl)
    ORDER BY step
  LOOP
    def := pg_get_functiondef(item.fn::regprocedure);
    IF position('[230]' IN def) > 0 THEN
      RAISE EXCEPTION '230: % already has the [230] change', item.fn;
    END IF;
    n := (length(def) - length(replace(def, item.anchor, ''))) / length(item.anchor);
    IF n <> item.expected THEN
      RAISE EXCEPTION '230: % expected % match(es) of the anchor, found %; the live definition differs', item.fn, item.expected, n;
    END IF;
    EXECUTE replace(def, item.anchor, item.repl);
  END LOOP;
END
$do$;

-- ── 2. Voucher codes on requests: same guessing limit as check_voucher_code ──
-- Live definition from 182_voucher_orders.sql, plus the failure log and limit of check_voucher_code (182).
CREATE OR REPLACE FUNCTION public.apply_request_voucher(p_request_id uuid, p_token uuid, p_code text, p_max numeric)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_r record;
  v_v public.vouchers;
  v_headers jsonb;
  v_visitor text;
BEGIN
  IF p_request_id IS NULL OR p_token IS NULL OR p_max IS NULL OR p_max < 0 OR p_max > 100000 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
  END IF;
  SELECT r.id, r.company_id, r.status, r.created_at, r.voucher_id INTO v_r
    FROM public.booking_requests r
   WHERE r.id = p_request_id AND r.notify_token = p_token
   FOR UPDATE;
  IF NOT FOUND OR v_r.status <> 'pending' OR v_r.voucher_id IS NOT NULL
     OR v_r.created_at < now() - interval '10 minutes' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  IF NOT public.voucher_widget_open(v_r.company_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_valid');
  END IF;
  -- [230] Guessing limit exactly as check_voucher_code (182): 10 wrong codes per visitor and
  -- 100 per company in 15 minutes, then no more checks for a while.
  BEGIN
    v_headers := nullif(current_setting('request.headers', true), '')::jsonb;
  EXCEPTION WHEN others THEN v_headers := NULL;
  END;
  v_visitor := md5(coalesce(nullif(btrim(v_headers->>'cf-connecting-ip'), ''),
                            nullif(btrim(split_part(v_headers->>'x-forwarded-for', ',', 1)), ''),
                            'unknown'));
  IF (SELECT count(*) FROM public.voucher_code_failures f
       WHERE f.company_id = v_r.company_id AND f.visitor = v_visitor AND f.created_at > now() - interval '15 minutes') >= 10
     OR (SELECT count(*) FROM public.voucher_code_failures f
       WHERE f.company_id = v_r.company_id AND f.created_at > now() - interval '15 minutes') >= 100 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'rate_limited');
  END IF;
  SELECT * INTO v_v FROM public.voucher_usable(v_r.company_id, p_code);
  IF v_v.id IS NULL THEN
    INSERT INTO public.voucher_code_failures (company_id, visitor) VALUES (v_r.company_id, v_visitor);
    DELETE FROM public.voucher_code_failures WHERE created_at < now() - interval '1 day';
    RETURN jsonb_build_object('ok', false, 'error', 'not_valid');
  END IF;
  UPDATE public.booking_requests SET voucher_id = v_v.id, voucher_max = round(p_max, 2) WHERE id = v_r.id;
  RETURN jsonb_build_object('ok', true);
END;
$$;
REVOKE ALL ON FUNCTION public.apply_request_voucher(uuid, uuid, text, numeric) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.apply_request_voucher(uuid, uuid, text, numeric) TO anon, authenticated;

-- ── 3. Own-company guard in three internal functions (bodies not in the repo) ─
-- Inserted right after the first BEGIN of the live body; the parameter name comes from pg_proc.
DO $do$
DECLARE
  item    record;
  def     text;
  v_arg   text;
  v_pre   text;
  v_guard text;
  n       int;
BEGIN
  FOR item IN
    SELECT * FROM (VALUES
      ('public.recompute_vehicle_readiness(uuid)', 'recompute_vehicle_readiness', 'vehicles'),
      ('public.ensure_cleaning_checklist_for_booking(uuid)', 'ensure_cleaning_checklist_for_booking', 'bookings'),
      ('public.ensure_mechanical_checklist_for_booking(uuid)', 'ensure_mechanical_checklist_for_booking', 'bookings')
    ) AS t(fn, fname, tbl)
  LOOP
    IF (SELECT l.lanname FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang WHERE p.oid = item.fn::regprocedure) <> 'plpgsql' THEN
      RAISE EXCEPTION '230: % is not plpgsql; guard not added', item.fn;
    END IF;
    SELECT CASE WHEN p.proargnames IS NOT NULL AND coalesce(p.proargnames[1], '') <> ''
                THEN quote_ident(item.fname) || '.' || quote_ident(p.proargnames[1]) ELSE '$1' END
      INTO v_arg FROM pg_proc p WHERE p.oid = item.fn::regprocedure;
    def := pg_get_functiondef(item.fn::regprocedure);
    IF position('[230]' IN def) > 0 THEN
      RAISE EXCEPTION '230: % already has the [230] guard', item.fn;
    END IF;
    SELECT count(*) INTO n FROM regexp_matches(def, 'AS \$function\$', 'g');
    IF n <> 1 THEN
      RAISE EXCEPTION '230: % expected one "AS $function$", found %', item.fn, n;
    END IF;
    -- Shortest text from "AS $function$" to the first whole word BEGIN (the body's top block);
    -- only whitespace or a DECLARE section may come before it.
    v_pre := substring(def FROM '(?i)AS \$function\$.*?\mBEGIN\M');
    IF v_pre IS NULL OR v_pre !~* '^AS \$function\$\s*(DECLARE\M.*)?\mBEGIN$' THEN
      RAISE EXCEPTION '230: % top-level BEGIN not found where expected', item.fn;
    END IF;
    SELECT count(*) INTO n FROM regexp_matches(v_pre, '\mBEGIN\M', 'gi');
    IF n <> 1 THEN
      RAISE EXCEPTION '230: % expected one BEGIN before the body, found %', item.fn, n;
    END IF;
    v_guard := 'IF auth.uid() IS NOT NULL AND EXISTS (SELECT 1 FROM public.' || item.tbl || ' x WHERE x.id = ' || v_arg
            || ' AND x.company_id IS DISTINCT FROM public.current_staff_company_id()) THEN RAISE EXCEPTION ''not_allowed'' USING ERRCODE = ''42501''; END IF; -- [230] own company only';
    EXECUTE replace(def, v_pre, v_pre || E'\n  ' || v_guard);
  END LOOP;
END
$do$;
-- Grants unchanged (089: authenticated + service_role; the replace keeps them).

-- ── 5. A booking's van and client belong to its company ──────────────────────
CREATE OR REPLACE FUNCTION public.bookings_same_company()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- [230] no van or client of another company on a booking
  IF NEW.vehicle_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.vehicles v WHERE v.id = NEW.vehicle_id AND v.company_id = NEW.company_id) THEN
    RAISE EXCEPTION 'vehicle_other_company' USING ERRCODE = '23514';
  END IF;
  IF NEW.customer_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.customers c WHERE c.id = NEW.customer_id AND c.company_id = NEW.company_id) THEN
    RAISE EXCEPTION 'customer_other_company' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.bookings_same_company() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS bookings_same_company ON public.bookings;
CREATE TRIGGER bookings_same_company
  BEFORE INSERT OR UPDATE OF vehicle_id, customer_id, company_id ON public.bookings
  FOR EACH ROW WHEN (NEW.vehicle_id IS NOT NULL OR NEW.customer_id IS NOT NULL)
  EXECUTE FUNCTION public.bookings_same_company();

-- ── 6. Voucher rows: managers and admins only ────────────────────────────────
DROP POLICY IF EXISTS "Staff read own company vouchers" ON public.vouchers;
DROP POLICY IF EXISTS "Managers read own company vouchers" ON public.vouchers;
CREATE POLICY "Managers read own company vouchers" ON public.vouchers
  FOR SELECT TO authenticated
  USING (company_id = (SELECT public.current_staff_company_id()) AND (SELECT public.current_staff_can_manage()));

-- ── 7. Guest deposit = the staff rule ────────────────────────────────────────
-- ISO code of a free-text country, as countryCode() in lib/payments/country.ts (same names).
CREATE OR REPLACE FUNCTION public.country_iso_code(p_text text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT m.code FROM (VALUES
    ('SK', ARRAY['sk', 'svk', 'slovakia', 'slovensko', 'slovenská republika', 'slowakei', 'słowacja', 'slovenska republika']),
    ('CZ', ARRAY['cz', 'cze', 'czechia', 'czech republic', 'česko', 'cesko', 'česká republika', 'ceska republika', 'tschechien', 'czechy', 'čechy']),
    ('AT', ARRAY['at', 'aut', 'austria', 'rakúsko', 'rakousko', 'österreich', 'osterreich']),
    ('DE', ARRAY['de', 'deu', 'germany', 'nemecko', 'německo', 'deutschland', 'niemcy']),
    ('PL', ARRAY['pl', 'pol', 'poland', 'poľsko', 'polsko', 'polen', 'polska']),
    ('HU', ARRAY['hu', 'hun', 'hungary', 'maďarsko', 'madarsko', 'ungarn', 'węgry', 'magyarország']),
    ('SI', ARRAY['si', 'svn', 'slovenia', 'slovinsko', 'slowenien', 'słowenia']),
    ('HR', ARRAY['hr', 'hrv', 'croatia', 'chorvátsko', 'chorvatsko', 'kroatien', 'chorwacja']),
    ('IT', ARRAY['it', 'ita', 'italy', 'taliansko', 'itálie', 'italien', 'włochy', 'italia']),
    ('NL', ARRAY['nl', 'nld', 'netherlands', 'holandsko', 'nizozemsko', 'niederlande', 'holandia', 'nederland']),
    ('BE', ARRAY['be', 'bel', 'belgium', 'belgicko', 'belgie', 'belgien', 'belgia']),
    ('FR', ARRAY['fr', 'fra', 'france', 'francúzsko', 'francie', 'frankreich', 'francja']),
    ('CH', ARRAY['ch', 'che', 'switzerland', 'švajčiarsko', 'švýcarsko', 'schweiz', 'szwajcaria']),
    ('GB', ARRAY['gb', 'gbr', 'uk', 'united kingdom', 'great britain', 'england', 'veľká británia', 'velká británie', 'großbritannien', 'wielka brytania']),
    ('UA', ARRAY['ua', 'ukr', 'ukraine', 'ukrajina', 'ukraina']),
    ('US', ARRAY['us', 'usa', 'united states', 'spojené štáty', 'spojené státy', 'vereinigte staaten', 'stany zjednoczone'])
  ) AS m(code, names)
  WHERE btrim(regexp_replace(lower(coalesce(p_text, '')), '\s+', ' ', 'g')) = ANY (m.names)
  LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.country_iso_code(text) FROM PUBLIC, anon, authenticated;

-- The deposit for a renter, as depositForCountry() in lib/payments/country.ts.
CREATE OR REPLACE FUNCTION public.deposit_for_country(p_normal numeric, p_foreign numeric, p_home text[], p_country text)
RETURNS numeric
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  -- [230] foreign-guest deposit (192), same rule as the staff side
  SELECT CASE
           WHEN p_foreign IS NULL OR cardinality(coalesce(p_home, '{}'::text[])) = 0 THEN p_normal
           WHEN public.country_iso_code(p_country) IS NULL OR public.country_iso_code(p_country) = ANY (p_home) THEN p_normal
           ELSE greatest(coalesce(p_normal, 0), p_foreign)
         END
$$;
REVOKE ALL ON FUNCTION public.deposit_for_country(numeric, numeric, text[], text) FROM PUBLIC, anon, authenticated;

-- get_guest_payments: live definition from 191_partial_deposit_refund.sql; only the deposit amount changes.
CREATE OR REPLACE FUNCTION public.get_guest_payments(p_code text, p_token uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'reference', b.booking_number,
    'bank', CASE WHEN cs.payments_enabled THEN jsonb_build_object(
      'iban', cs.payment_iban, 'bic', cs.payment_bic,
      'name', coalesce(nullif(cs.payment_account_name, ''), cs.name)) END,
    'own_invoice', coalesce(cs.payment_own_invoice, false),
    'card', CASE WHEN cs.payments_enabled AND cs.payment_card_enabled AND c.stripe_connect_status = 'active'
                 THEN cs.payment_card_scope END,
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

-- ── 8. No card checkout for a cash payment ───────────────────────────────────
-- Live definition from 162_payments_auto_card.sql, plus the method check.
CREATE OR REPLACE FUNCTION public.get_guest_card_checkout(p_code text, p_token uuid, p_payment_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'account', c.stripe_connect_account_id,
    'scope', cs.payment_card_scope,
    'payment_id', p.id, 'number', p.number, 'kind', p.kind,
    'amount', p.amount - p.paid_amount, 'currency', p.currency,
    'booking_number', b.booking_number, 'company', coalesce(nullif(cs.name, ''), c.name),
    'email', b.customer_email)
  FROM public.bookings b
  JOIN public.companies c ON c.id = b.company_id
  JOIN public.company_settings cs ON cs.id = b.company_id
  JOIN public.booking_payments p ON p.booking_id = b.id AND p.company_id = b.company_id
  WHERE b.booking_number = p_code
    AND p_token IS NOT NULL AND b.guest_access_token = p_token
    AND p.id = p_payment_id
    AND p.status IN ('requested', 'partly_paid')
    AND p.method IS DISTINCT FROM 'cash' -- [230] a cash payment is paid in cash
    AND b.status IN ('confirmed', 'on_rent')
    AND cs.payments_enabled AND cs.payment_card_enabled
    AND c.stripe_connect_status = 'active' AND c.stripe_connect_account_id IS NOT NULL
$$;
REVOKE ALL ON FUNCTION public.get_guest_card_checkout(text, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_guest_card_checkout(text, uuid, uuid) TO anon, authenticated;

-- ── 9. Online check-in locked once the trip started (save patched above) ─────
-- guest_get_checkin: live definition from 195_licence_categories.sql, plus the new lock rules and lock_reason.
CREATE OR REPLACE FUNCTION public.guest_get_checkin(p_code text, p_token uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'enabled', public.company_has_addon(b.company_id, 'digital_contracts'),
    -- [230] also locked on rent / completed or with a signed contract; lock_reason says why.
    'locked', coalesce(r.verified_at IS NOT NULL, false)
              OR b.status::text IN ('cancelled', 'on_rent', 'completed')
              OR b.return_at < public.get_company_now(b.company_id)
              OR EXISTS (SELECT 1 FROM public.contracts k WHERE k.booking_id = b.id AND k.status = 'signed'),
    'lock_reason', CASE
        WHEN b.status::text = 'cancelled' THEN 'cancelled'
        WHEN b.status::text = 'completed' OR b.return_at < public.get_company_now(b.company_id) THEN 'past'
        WHEN b.status::text = 'on_rent'
          OR EXISTS (SELECT 1 FROM public.contracts k WHERE k.booking_id = b.id AND k.status = 'signed') THEN 'started'
        WHEN r.verified_at IS NOT NULL THEN 'verified'
      END,
    'submitted_at', r.submitted_at,
    'pickup_at', b.pickup_at,
    'timezone', cs.company_timezone,
    -- 195: the licence the van needs, from its maximum weight (B when unknown or up to 3,500 kg).
    'required_licence', CASE WHEN v.max_weight_kg > 7500 THEN 'C'
                             WHEN v.max_weight_kg > 3500 THEN 'C1'
                             ELSE 'B' END,
    'driver_rules', jsonb_build_object(
      'min_age', greatest(cs.driver_min_age, cs.insurer_min_age),
      'max_age', least(cs.driver_max_age, cs.insurer_max_age),
      'min_licence_years', greatest(cs.driver_min_licence_years, cs.insurer_min_licence_years)),
    'renter', CASE WHEN r.booking_id IS NULL THEN
        jsonb_build_object('renter_type', 'individual', 'full_name', b.customer_name,
                           'email', b.customer_email, 'phone', b.customer_phone,
                           'phone_on_whatsapp', NULL)
      ELSE jsonb_build_object(
        'renter_type', r.renter_type, 'full_name', r.full_name, 'street', r.street,
        'postal_code', r.postal_code, 'city', r.city, 'country', r.country,
        'date_of_birth', r.date_of_birth, 'id_document_number', r.id_document_number,
        'phone', r.phone, 'email', r.email, 'company_name', r.company_name,
        'company_ico', r.company_ico, 'company_dic', r.company_dic,
        'company_ic_dph', r.company_ic_dph, 'represented_by', r.represented_by,
        'phone_on_whatsapp', r.phone_on_whatsapp)
      END,
    'drivers', coalesce((
        SELECT jsonb_agg(jsonb_build_object('position', d.position, 'full_name', d.full_name,
                                            'licence_number', d.licence_number,
                                            'date_of_birth', d.date_of_birth,
                                            'licence_issued_on', d.licence_issued_on,
                                            'licence_categories', to_jsonb(d.licence_categories)) ORDER BY d.position)
          FROM public.booking_drivers d WHERE d.booking_id = b.id), '[]'::jsonb)
  )
  FROM public.bookings b
  LEFT JOIN public.booking_renters r ON r.booking_id = b.id
  LEFT JOIN public.company_settings cs ON cs.id = b.company_id
  LEFT JOIN public.vehicles v ON v.id = b.vehicle_id AND v.company_id = b.company_id
  WHERE b.booking_number = p_code
    AND p_token IS NOT NULL
    AND b.guest_access_token = p_token
$$;
REVOKE ALL ON FUNCTION public.guest_get_checkin(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.guest_get_checkin(text, uuid) TO anon, authenticated;

-- ── 10 + 11. Staff "Received" checks; overpaid card rows can be refunded ─────
-- update_payment: live definition from 191_partial_deposit_refund.sql, plus:
--   received: 'already_paid' when paid, 'over_remaining' above what is left;
--   refund_due / refunded: also on a row that is waiting for a refund (paid twice by card).
CREATE OR REPLACE FUNCTION public.update_payment(
  p_payment_id uuid, p_action text, p_amount numeric DEFAULT NULL, p_due_date date DEFAULT NULL,
  p_method text DEFAULT NULL, p_path text DEFAULT NULL
)
RETURNS public.booking_payments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_staff record;
  v_p public.booking_payments;
  v_own_invoice boolean;
  v_paid numeric;
  v_number text;
BEGIN
  SELECT * INTO v_staff FROM public.payment_staff();
  IF v_staff.company_id IS NULL THEN RAISE EXCEPTION 'no_permission' USING ERRCODE = '42501'; END IF;
  SELECT * INTO v_p FROM public.booking_payments
   WHERE id = p_payment_id AND company_id = v_staff.company_id FOR UPDATE;
  IF v_p.id IS NULL THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002'; END IF;
  IF p_action <> 'received' AND NOT v_staff.manager THEN
    RAISE EXCEPTION 'no_permission' USING ERRCODE = '42501';
  END IF;
  IF p_method IS NOT NULL AND p_method NOT IN ('transfer', 'cash', 'card') THEN RAISE EXCEPTION 'bad_method' USING ERRCODE = '22023'; END IF;

  IF p_action = 'received' THEN
    IF v_p.status = 'cancelled' THEN RAISE EXCEPTION 'cancelled' USING ERRCODE = 'P0001'; END IF;
    -- [230] nothing more on a paid payment, and never more than what is left to pay.
    IF v_p.status = 'paid' THEN RAISE EXCEPTION 'already_paid' USING ERRCODE = 'P0001'; END IF;
    IF p_amount IS NULL OR p_amount <= 0 THEN RAISE EXCEPTION 'bad_amount' USING ERRCODE = '22023'; END IF;
    IF round(p_amount, 2) > round(v_p.amount - v_p.paid_amount, 2) THEN
      RAISE EXCEPTION 'over_remaining' USING ERRCODE = 'P0001';
    END IF;
    v_paid := round(v_p.paid_amount + p_amount, 2);
    SELECT cs.payment_own_invoice INTO v_own_invoice FROM public.company_settings cs WHERE cs.id = v_staff.company_id;
    UPDATE public.booking_payments SET
      paid_amount = v_paid,
      status = CASE WHEN v_paid >= amount THEN 'paid' ELSE 'partly_paid' END,
      paid_at = now(), paid_by = v_staff.profile_id,
      method = coalesce(nullif(p_method, ''), method),
      invoice_status = CASE WHEN kind = 'deposit' OR coalesce(v_own_invoice, false) THEN invoice_status ELSE 'to_send' END
    WHERE id = v_p.id RETURNING * INTO v_p;
    SELECT b.booking_number INTO v_number FROM public.bookings b WHERE b.id = v_p.booking_id;
    PERFORM public.push_enqueue(v_p.company_id, 'payment_received', 'payment_received:' || v_p.id || ':' || v_paid,
      jsonb_build_object('payment_id', v_p.id, 'booking_id', v_p.booking_id, 'booking_number', v_number,
                         'number', v_p.number, 'amount', p_amount, 'currency', v_p.currency, 'kind', v_p.kind,
                         'path', '/staff/bookings/' || v_p.booking_id),
      NULL, v_staff.profile_id);
  ELSIF p_action = 'edit' THEN
    IF v_p.status <> 'requested' OR v_p.paid_amount > 0 THEN RAISE EXCEPTION 'already_paid' USING ERRCODE = 'P0001'; END IF;
    IF p_amount IS NOT NULL AND (p_amount <= 0 OR p_amount > 1000000) THEN RAISE EXCEPTION 'bad_amount' USING ERRCODE = '22023'; END IF;
    UPDATE public.booking_payments SET
      amount = coalesce(round(p_amount, 2), amount),
      due_date = coalesce(p_due_date, due_date),
      method = coalesce(p_method, method)
    WHERE id = v_p.id RETURNING * INTO v_p;
  ELSIF p_action = 'cancel' THEN
    IF v_p.paid_amount > 0 THEN RAISE EXCEPTION 'already_paid' USING ERRCODE = 'P0001'; END IF;
    UPDATE public.booking_payments SET status = 'cancelled', cancelled_at = now()
    WHERE id = v_p.id RETURNING * INTO v_p;
  ELSIF p_action = 'emailed' THEN
    UPDATE public.booking_payments SET emailed_at = now() WHERE id = v_p.id RETURNING * INTO v_p;
  ELSIF p_action = 'reminded' THEN
    UPDATE public.booking_payments SET reminded_at = now(), reminder_count = reminder_count + 1
    WHERE id = v_p.id RETURNING * INTO v_p;
  ELSIF p_action = 'invoice_sent' THEN
    IF p_path IS NOT NULL AND split_part(p_path, '/', 1) <> v_staff.company_id::text THEN
      RAISE EXCEPTION 'bad_path' USING ERRCODE = '22023';
    END IF;
    UPDATE public.booking_payments SET invoice_status = 'sent', invoice_sent_at = now(),
      invoice_path = coalesce(p_path, invoice_path)
    WHERE id = v_p.id RETURNING * INTO v_p;
  ELSIF p_action IN ('refund_due', 'refunded') THEN
    -- [230] also a row waiting for a refund (paid twice by card, payment_system_mark).
    IF (v_p.kind <> 'deposit' AND v_p.refund_status IS NULL) OR v_p.paid_amount <= 0 THEN
      RAISE EXCEPTION 'not_a_paid_deposit' USING ERRCODE = 'P0001';
    END IF;
    -- 191: 'refunded' takes the amount given back (default: all of it); the rest is kept.
    IF p_action = 'refunded' AND p_amount IS NOT NULL AND (p_amount <= 0 OR round(p_amount, 2) > v_p.paid_amount) THEN
      RAISE EXCEPTION 'bad_amount' USING ERRCODE = '22023';
    END IF;
    UPDATE public.booking_payments SET
      refund_status = CASE WHEN p_action = 'refunded' THEN 'refunded' ELSE 'to_refund' END,
      refunded_at = CASE WHEN p_action = 'refunded' THEN now() ELSE NULL END,
      refunded_amount = CASE WHEN p_action = 'refunded' THEN coalesce(round(p_amount, 2), paid_amount) ELSE NULL END
    WHERE id = v_p.id RETURNING * INTO v_p;
  ELSE
    RAISE EXCEPTION 'bad_action' USING ERRCODE = '22023';
  END IF;
  RETURN v_p;
END;
$$;
REVOKE ALL ON FUNCTION public.update_payment(uuid, text, numeric, date, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_payment(uuid, text, numeric, date, text, text) TO authenticated;

-- payment_system_mark: live definition from 191_partial_deposit_refund.sql, plus the paid-twice row
-- ('card_paid') and its Stripe refund ('card_refunded').
CREATE OR REPLACE FUNCTION public.payment_system_mark(
  p_payment_id uuid, p_action text, p_amount numeric DEFAULT NULL, p_ref text DEFAULT NULL
)
RETURNS public.booking_payments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_p public.booking_payments;
  v_own_invoice boolean;
  v_paid numeric;
  v_number text;
  v_year integer;
  v_no integer;
BEGIN
  SELECT * INTO v_p FROM public.booking_payments WHERE id = p_payment_id FOR UPDATE;
  IF v_p.id IS NULL THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002'; END IF;

  IF p_action = 'emailed' THEN
    UPDATE public.booking_payments SET emailed_at = now() WHERE id = v_p.id RETURNING * INTO v_p;
  ELSIF p_action = 'reminded' THEN
    UPDATE public.booking_payments SET reminded_at = now(), reminder_count = reminder_count + 1
    WHERE id = v_p.id RETURNING * INTO v_p;
  ELSIF p_action = 'card_session' THEN
    UPDATE public.booking_payments SET stripe_session_id = left(p_ref, 255) WHERE id = v_p.id RETURNING * INTO v_p;
  ELSIF p_action = 'card_paid' THEN
    IF v_p.stripe_payment_ref = p_ref THEN RETURN v_p; END IF;  -- repeated webhook
    IF v_p.status IN ('paid', 'cancelled') THEN
      -- [230] Paid twice by card (two tabs, or card after the transfer was marked received): keep
      -- the money as its own paid row waiting for a refund, once per Stripe payment, and return
      -- that row (another id than the payment's) so the webhook can tell staff.
      IF p_ref IS NULL OR btrim(p_ref) = '' OR p_amount IS NULL OR p_amount <= 0 THEN RETURN v_p; END IF;
      IF EXISTS (SELECT 1 FROM public.booking_payments x
                  WHERE x.company_id = v_p.company_id AND x.booking_id = v_p.booking_id
                    AND x.stripe_payment_ref = left(p_ref, 255)) THEN
        RETURN v_p;  -- repeated webhook for the second payment
      END IF;
      v_year := extract(year FROM (now() AT TIME ZONE public.company_tz(v_p.company_id)))::integer;
      INSERT INTO public.payment_number_counters AS c (company_id, year, last_no)
      VALUES (v_p.company_id, v_year, 1)
      ON CONFLICT (company_id, year) DO UPDATE SET last_no = c.last_no + 1
      RETURNING last_no INTO v_no;
      INSERT INTO public.booking_payments (company_id, booking_id, number, kind, method, amount, currency,
                                           status, paid_amount, paid_at, stripe_payment_ref, invoice_status,
                                           refund_status, note)
      VALUES (v_p.company_id, v_p.booking_id, 'PF-' || v_year || '-' || lpad(v_no::text, 4, '0'),
              CASE WHEN v_p.kind = 'deposit' THEN 'deposit' ELSE 'custom' END, 'card',
              round(p_amount, 2), v_p.currency, 'paid', round(p_amount, 2), now(), left(p_ref, 255), 'none',
              'to_refund', left('Paid twice by card - refund (' || v_p.number || ')', 500))
      RETURNING * INTO v_p;
      -- Staff are told at once (Kevin 2026-12-27: record it, a refund task and a push).
      SELECT b.booking_number INTO v_number FROM public.bookings b WHERE b.id = v_p.booking_id;
      PERFORM public.push_enqueue(v_p.company_id, 'payment_received', 'payment_received:' || v_p.id || ':' || v_p.paid_amount,
        jsonb_build_object('payment_id', v_p.id, 'booking_id', v_p.booking_id, 'booking_number', v_number,
                           'number', v_p.number, 'amount', v_p.paid_amount, 'currency', v_p.currency, 'kind', v_p.kind,
                           'method', 'card', 'paid_twice', true, 'path', '/staff/bookings/' || v_p.booking_id));
      RETURN v_p;
    END IF;
    IF p_amount IS NULL OR p_amount <= 0 THEN RAISE EXCEPTION 'bad_amount' USING ERRCODE = '22023'; END IF;
    v_paid := round(v_p.paid_amount + p_amount, 2);
    SELECT cs.payment_own_invoice INTO v_own_invoice FROM public.company_settings cs WHERE cs.id = v_p.company_id;
    UPDATE public.booking_payments SET
      paid_amount = v_paid, method = 'card', stripe_payment_ref = left(p_ref, 255),
      status = CASE WHEN v_paid >= amount THEN 'paid' ELSE 'partly_paid' END,
      paid_at = now(), paid_by = NULL,
      invoice_status = CASE WHEN kind = 'deposit' OR coalesce(v_own_invoice, false) THEN invoice_status ELSE 'to_send' END
    WHERE id = v_p.id RETURNING * INTO v_p;
    SELECT b.booking_number INTO v_number FROM public.bookings b WHERE b.id = v_p.booking_id;
    PERFORM public.push_enqueue(v_p.company_id, 'payment_received', 'payment_received:' || v_p.id || ':' || v_paid,
      jsonb_build_object('payment_id', v_p.id, 'booking_id', v_p.booking_id, 'booking_number', v_number,
                         'number', v_p.number, 'amount', p_amount, 'currency', v_p.currency, 'kind', v_p.kind,
                         'method', 'card', 'path', '/staff/bookings/' || v_p.booking_id));
  ELSIF p_action = 'card_refunded' THEN
    -- 191: p_amount = everything Stripe has refunded on this charge so far (a repeat event sets the same value).
    -- [230] also a paid-twice row (refund_status set).
    IF v_p.kind = 'deposit' OR v_p.refund_status IS NOT NULL THEN
      UPDATE public.booking_payments SET refund_status = 'refunded', refunded_at = now(),
        refunded_amount = least(coalesce(round(p_amount, 2), paid_amount), paid_amount)
      WHERE id = v_p.id RETURNING * INTO v_p;
    END IF;
  ELSE
    RAISE EXCEPTION 'bad_action' USING ERRCODE = '22023';
  END IF;
  RETURN v_p;
END;
$$;
REVOKE ALL ON FUNCTION public.payment_system_mark(uuid, text, numeric, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.payment_system_mark(uuid, text, numeric, text) TO service_role;

-- voucher_system_card_paid: live definition from 184_voucher_card.sql, plus the paid-twice note.
CREATE OR REPLACE FUNCTION public.voucher_system_card_paid(
  p_voucher_id uuid, p_company_id uuid, p_amount numeric, p_currency text, p_ref text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_v public.vouchers;
  v_months integer;
  v_own_invoice boolean;
  v_today date;
BEGIN
  SELECT * INTO v_v FROM public.vouchers
   WHERE id = p_voucher_id AND company_id = p_company_id FOR UPDATE;
  IF v_v.id IS NULL THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002'; END IF;
  IF v_v.status = 'active' AND v_v.stripe_payment_ref IS NOT DISTINCT FROM p_ref THEN
    RETURN jsonb_build_object('voucher', to_jsonb(v_v), 'changed', false);
  END IF;
  IF v_v.status <> 'pending_payment' THEN
    -- [230] Paid by card when no longer waiting for payment (paid twice, or cancelled): note it on
    -- the voucher for a refund, once per Stripe payment, and say so (overpaid) instead of failing.
    IF p_ref IS NULL OR btrim(p_ref) = '' OR position(left(p_ref, 255) IN coalesce(v_v.note, '')) > 0 THEN
      RETURN jsonb_build_object('voucher', to_jsonb(v_v), 'changed', false, 'overpaid', false);
    END IF;
    UPDATE public.vouchers SET
      note = left('Paid twice by card - refund ' || to_char(round(coalesce(p_amount, 0), 2), 'FM9999990.00') || ' '
                  || upper(coalesce(p_currency, '')) || ' (' || left(p_ref, 255) || ')'
                  || coalesce(' | ' || nullif(btrim(note), ''), ''), 500)
    WHERE id = v_v.id RETURNING * INTO v_v;
    RETURN jsonb_build_object('voucher', to_jsonb(v_v), 'changed', false, 'overpaid', true);
  END IF;
  IF upper(coalesce(p_currency, '')) <> upper(v_v.currency) OR round(coalesce(p_amount, 0), 2) < v_v.amount THEN
    RAISE EXCEPTION 'amount_mismatch' USING ERRCODE = 'P0001';
  END IF;
  SELECT cs.voucher_validity_months, cs.payment_own_invoice INTO v_months, v_own_invoice
    FROM public.company_settings cs WHERE cs.id = v_v.company_id;
  v_today := (now() AT TIME ZONE public.company_tz(v_v.company_id))::date;
  UPDATE public.vouchers SET
    status = 'active', paid_at = now(), paid_method = 'card', paid_by = NULL, stripe_payment_ref = p_ref,
    issued_at = now(), expires_at = (v_today + make_interval(months => coalesce(v_months, 12)))::date,
    invoice_status = CASE WHEN vat_mode = 'single' AND NOT coalesce(v_own_invoice, false) THEN 'to_send' ELSE 'none' END
  WHERE id = v_v.id RETURNING * INTO v_v;
  RETURN jsonb_build_object('voucher', to_jsonb(v_v), 'changed', true);
END;
$$;
REVOKE ALL ON FUNCTION public.voucher_system_card_paid(uuid, uuid, numeric, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.voucher_system_card_paid(uuid, uuid, numeric, text, text) TO service_role;

-- ── 13. Company address and phones: the guest function (the column revoke is migration 231,
--    applied after the app that uses this function is live) ──
-- A guest of one booking (renter or co-driver link, as get_guest_booking) gets their company's
-- address and phones. NULL for anything else.
CREATE OR REPLACE FUNCTION public.get_guest_company_contacts(p_code text, p_token uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'address', c.address,
    'contact_phone', c.contact_phone,
    'emergency_accident_phone_primary', c.emergency_accident_phone_primary,
    'emergency_accident_phone_secondary', c.emergency_accident_phone_secondary,
    'emergency_breakdown_phone_primary', c.emergency_breakdown_phone_primary,
    'emergency_breakdown_phone_secondary', c.emergency_breakdown_phone_secondary)
  FROM public.bookings b
  JOIN public.companies c ON c.id = b.company_id
  WHERE b.booking_number = p_code
    AND p_token IS NOT NULL
    AND (b.guest_access_token = p_token OR b.guest_group_token = p_token)
$$;
REVOKE ALL ON FUNCTION public.get_guest_company_contacts(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_guest_company_contacts(text, uuid) TO anon, authenticated;

COMMIT;
