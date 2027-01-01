-- 248: worker data limits, part 2: bookings through checked functions (Kevin 2027-01-01).
--
-- Live definitions read from the database on 2027-01-01 (the repo copies are out of date).
--
--   0. "Can do handovers" becomes opt-in: default false, and existing staff who are not managers
--      get it switched off (managers see everything anyway). Managers tick it per person.
--   1. current_staff_sees_guests(): a manager, or a member of staff with "Can do handovers".
--   2. staff_bookings(): the company's bookings for staff pages. Managers and handover staff get
--      every column; other staff get no guest name, phone, e-mail, prices, discounts, guest links
--      or internal notes, and only the guest-count / pets / airport / extra-driver keys of the
--      imported booking data (what Operations shows to prepare the van).
--   3. staff_ops_bookings(): the Operations list (same columns as the ops_bookings view), for
--      the caller's company only, with guest name, phone and e-mail only for handover staff.
--      The checklist counts are limited to the company before they are added up.
--   4. staff_booking_advance(): the handover puts a booking on rent, the return closes it.
--      Managers and handover staff only, and only with that checklist on the booking. Before,
--      only managers could write bookings, so workers could not finish a handover or return.
--   5. patch_booking_staff_meta(_keys): now SECURITY DEFINER, so handover staff can save km,
--      evidence and extras on a checklist. Managers: any key, as before. Handover staff: only the
--      8 checklist keys, and only on a booking with a handover or return checklist.
--   6. get_staff_booking_redacted / list_staff_bookings_redacted: also for admins, handover
--      staff and trainees (they got "not found" on the booking page).
--   7. staff_booking_requests(): the booking requests of the company, managers and handover
--      staff only (the contract reads the request's guests, packages and discount).
--   8. Base tables: bookings and booking_requests are read by managers only; renters and drivers
--      (licence, date of birth, address) by managers and handover staff only.
--   9. The booking-documents upload rule and the booking_extras rules ask the checked functions.
--  10. booking_deposit_request(): the handover's "Show payment QR" (open transfer deposit).
--  11. Safety check: stops if any rule or invoker trigger still reads the closed tables itself.
--
-- Rollback: supabase/rollback/248_rollback.sql

BEGIN;

-- ── 0. "Can do handovers" is opt-in ─────────────────────────────────────────
ALTER TABLE public.staff_profiles ALTER COLUMN can_handover SET DEFAULT false;
UPDATE public.staff_profiles
   SET can_handover = false
 WHERE can_handover IS TRUE
   AND role IS DISTINCT FROM 'admin'
   AND can_manage IS NOT TRUE;

-- ── 1. who sees guest details ───────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.current_staff_sees_guests()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.staff_profiles
     WHERE auth_user_id = auth.uid()
       AND active IS TRUE
       AND (role = 'admin' OR can_manage = true OR can_handover = true)
  )
$$;
REVOKE ALL ON FUNCTION public.current_staff_sees_guests() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.current_staff_sees_guests() TO authenticated;

-- A booking of the caller's own company (used by the renters / drivers insert rules, which can
-- no longer look at bookings themselves).
CREATE OR REPLACE FUNCTION public.staff_booking_in_company(p_booking_id uuid, p_company_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.bookings b
     WHERE b.id = p_booking_id
       AND b.company_id = p_company_id
       AND b.company_id = public.current_staff_company_id()
  )
$$;
REVOKE ALL ON FUNCTION public.staff_booking_in_company(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.staff_booking_in_company(uuid, uuid) TO authenticated;

-- ── 2. staff_bookings() ─────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.staff_bookings()
RETURNS SETOF public.bookings
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH me AS (
    SELECT public.current_staff_company_id() AS company_id,
           public.current_staff_sees_guests() AS sees_guests
  )
  SELECT r.*
    FROM me
    JOIN public.bookings b ON b.company_id = me.company_id
    CROSS JOIN LATERAL jsonb_populate_record(b,
      CASE WHEN me.sees_guests THEN '{}'::jsonb ELSE jsonb_build_object(
        'customer_name', NULL, 'customer_phone', NULL, 'customer_email', NULL, 'customer_id', NULL,
        'agreed_price', NULL, 'discount_type', NULL, 'discount_value', NULL, 'discount_note', NULL,
        'one_way_fee', NULL, 'payment_type', NULL, 'internal_notes', NULL,
        'booking_code', NULL, 'guest_access_token', NULL, 'guest_group_token', NULL, 'rebook_code', NULL,
        'staff_metadata', CASE WHEN jsonb_typeof(b.staff_metadata) = 'object'
                               THEN b.staff_metadata - 'booking_request' - 'voucher_payment' ELSE b.staff_metadata END,
        'source_metadata', (
          SELECT jsonb_object_agg(e.key, e.value)
            FROM jsonb_each(CASE WHEN jsonb_typeof(b.source_metadata) = 'object' THEN b.source_metadata ELSE '{}'::jsonb END) e
           WHERE e.key IN ('adults', 'guests', 'pax', 'passengers', 'num_guests', 'guest_count', 'persons', 'people',
                           'pets', 'pet', 'with_pets', 'bring_pets', 'has_pets',
                           'airport', 'airport_pickup', 'airport_transfer', 'airport_collection', 'airport_drop',
                           'extra_driver', 'additional_driver', 'second_driver', 'extra_bestuurder'))
      ) END) r
$$;
REVOKE ALL ON FUNCTION public.staff_bookings() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.staff_bookings() TO authenticated;

-- ── 3. staff_ops_bookings() ─────────────────────────────────────────────────
-- Same columns and rules as the ops_bookings view (082, live 2027-01-01). Keep the two in step.
CREATE OR REPLACE FUNCTION public.staff_ops_bookings()
RETURNS SETOF public.ops_bookings
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH me AS (
    SELECT public.current_staff_company_id() AS company_id,
           public.current_staff_sees_guests() AS sees_guests
  ),
  ci AS (
    SELECT ci.booking_id, ci.checklist_type, ci.status, items.id AS item_id, items.checked
      FROM me
      JOIN public.checklist_instances ci ON ci.company_id = me.company_id
      LEFT JOIN public.checklist_instance_items items ON items.instance_id = ci.id
  )
  SELECT b.id,
    b.company_id,
    b.booking_number,
    b.status AS booking_status,
    b.pickup_at,
    b.return_at,
    CASE WHEN me.sees_guests THEN b.customer_name END,
    CASE WHEN me.sees_guests THEN b.customer_phone END,
    CASE WHEN me.sees_guests THEN b.customer_email END,
    b.notes,
    v.id AS vehicle_id,
    v.name AS vehicle_name,
    v.status AS vehicle_status,
    v.operational_hold,
        CASE
            WHEN b.status = 'cancelled'::booking_status THEN 'cancelled'::text
            WHEN b.status = 'completed'::booking_status OR COALESCE(r.checklist_done, false) THEN 'completed'::text
            WHEN b.status = 'on_rent'::booking_status OR COALESCE(h.checklist_done, false) THEN 'on_rent'::text
            ELSE b.status::text
        END AS operational_status,
        CASE
            WHEN b.status = 'cancelled'::booking_status THEN 'cancelled'::text
            WHEN b.status = 'completed'::booking_status OR COALESCE(r.checklist_done, false) THEN 'completed'::text
            WHEN (b.status = 'on_rent'::booking_status OR COALESCE(h.checklist_done, false)) AND get_company_now(b.company_id) >= b.return_at THEN 'start_return'::text
            WHEN b.status = 'on_rent'::booking_status OR COALESCE(h.checklist_done, false) THEN 'await_return'::text
            WHEN get_company_now(b.company_id) >= b.pickup_at AND get_company_now(b.company_id) < b.return_at THEN 'start_handover'::text
            WHEN get_company_now(b.company_id) < b.pickup_at THEN 'prepare_for_pickup'::text
            ELSE 'check_booking'::text
        END AS next_action,
    EXTRACT(epoch FROM b.pickup_at - get_company_now(b.company_id)) / 3600::numeric AS hours_to_pickup,
        CASE
            WHEN date(b.pickup_at) = date(get_company_now(b.company_id)) AND (b.status <> ALL (ARRAY['on_rent'::booking_status, 'completed'::booking_status, 'cancelled'::booking_status])) AND NOT COALESCE(h.checklist_done, false) THEN 'pickup_today'::text
            WHEN date(b.return_at) = date(get_company_now(b.company_id)) AND (b.status <> ALL (ARRAY['completed'::booking_status, 'cancelled'::booking_status])) AND NOT COALESCE(r.checklist_done, false) THEN 'return_today'::text
            WHEN get_company_now(b.company_id) > b.return_at AND b.status <> 'completed'::booking_status AND NOT COALESCE(r.checklist_done, false) THEN 'overdue_return'::text
            ELSE NULL::text
        END AS ops_flag,
        CASE
            WHEN get_company_now(b.company_id) > b.return_at AND b.status <> 'completed'::booking_status AND NOT COALESCE(r.checklist_done, false) THEN true
            ELSE false
        END AS is_overdue,
        CASE
            WHEN get_company_now(b.company_id) > b.return_at AND b.status <> 'completed'::booking_status THEN 1
            WHEN date(b.return_at) = date(get_company_now(b.company_id)) THEN 2
            WHEN date(b.pickup_at) = date(get_company_now(b.company_id)) THEN 3
            WHEN b.pickup_at > get_company_now(b.company_id) THEN 4
            ELSE 5
        END AS ops_priority,
        CASE
            WHEN v.operational_hold = true THEN true
            ELSE false
        END AS vehicle_blocked,
    COALESCE(h.total_items, 0::bigint) AS handover_items_total,
    COALESCE(h.completed_items, 0::bigint) AS handover_items_done,
    COALESCE(h.checklist_done, false) AS handover_checklist_done,
    COALESCE(r.total_items, 0::bigint) AS return_items_total,
    COALESCE(r.completed_items, 0::bigint) AS return_items_done,
    COALESCE(r.checklist_done, false) AS return_checklist_done,
    COALESCE(c.total_items, 0::bigint) AS cleaning_items_total,
    COALESCE(c.completed_items, 0::bigint) AS cleaning_items_done
   FROM me
     JOIN public.bookings b ON b.company_id = me.company_id
     LEFT JOIN public.vehicles v ON v.id = b.vehicle_id
     LEFT JOIN ( SELECT ci.booking_id,
            count(ci.item_id) AS total_items,
            count(*) FILTER (WHERE ci.checked = true) AS completed_items,
            bool_or(ci.status = 'completed'::text) AS checklist_done
           FROM ci
          WHERE ci.checklist_type = ANY (ARRAY['handover'::text, 'pickup'::text])
          GROUP BY ci.booking_id) h ON h.booking_id = b.id
     LEFT JOIN ( SELECT ci.booking_id,
            count(ci.item_id) AS total_items,
            count(*) FILTER (WHERE ci.checked = true) AS completed_items,
            bool_or(ci.status = 'completed'::text) AS checklist_done
           FROM ci
          WHERE ci.checklist_type = 'return'::text
          GROUP BY ci.booking_id) r ON r.booking_id = b.id
     LEFT JOIN ( SELECT ci.booking_id,
            count(ci.item_id) AS total_items,
            count(*) FILTER (WHERE ci.checked = true) AS completed_items
           FROM ci
          WHERE ci.checklist_type = 'cleaning'::text
          GROUP BY ci.booking_id) c ON c.booking_id = b.id
$$;
REVOKE ALL ON FUNCTION public.staff_ops_bookings() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.staff_ops_bookings() TO authenticated;

-- ── 4. staff_booking_advance(): handover → on rent, return → completed ──────
-- Returns the booking's status afterwards, so the checklist can tell "moved", "already there"
-- and "something else" apart (as the 238 checks did with the direct update).
CREATE OR REPLACE FUNCTION public.staff_booking_advance(p_booking_id uuid, p_to text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_company uuid := public.current_staff_company_id();
  v_status  text;
BEGIN
  IF v_company IS NULL OR NOT public.current_staff_sees_guests() THEN
    RAISE EXCEPTION 'not_allowed' USING ERRCODE = '42501';
  END IF;
  IF p_to NOT IN ('on_rent', 'completed') THEN
    RAISE EXCEPTION 'bad_status' USING ERRCODE = '22023';
  END IF;

  IF p_to = 'on_rent' THEN
    UPDATE public.bookings b SET status = 'on_rent'
     WHERE b.id = p_booking_id AND b.company_id = v_company AND b.status = 'confirmed'
       AND EXISTS (SELECT 1 FROM public.checklist_instances ci
                    WHERE ci.booking_id = b.id AND ci.company_id = v_company
                      AND ci.checklist_type IN ('handover', 'pickup'));
  ELSE
    -- On rent, or still confirmed with its handover checklist completed (238: the on-rent write
    -- of the handover may have failed).
    UPDATE public.bookings b SET status = 'completed'
     WHERE b.id = p_booking_id AND b.company_id = v_company
       AND EXISTS (SELECT 1 FROM public.checklist_instances ci
                    WHERE ci.booking_id = b.id AND ci.company_id = v_company AND ci.checklist_type = 'return')
       AND (b.status = 'on_rent'
            OR (b.status = 'confirmed' AND EXISTS (
                  SELECT 1 FROM public.checklist_instances h
                   WHERE h.booking_id = b.id AND h.company_id = v_company
                     AND h.checklist_type IN ('handover', 'pickup') AND h.status = 'completed')));
  END IF;

  SELECT b.status::text INTO v_status FROM public.bookings b
   WHERE b.id = p_booking_id AND b.company_id = v_company;
  RETURN v_status;
END;
$$;
REVOKE ALL ON FUNCTION public.staff_booking_advance(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.staff_booking_advance(uuid, text) TO authenticated;

-- ── 5. staff_metadata patches: SECURITY DEFINER, same body (live 149 / 150) ──
CREATE OR REPLACE FUNCTION public.patch_booking_staff_meta(p_booking_id uuid, p_key text, p_value jsonb)
 RETURNS jsonb
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  UPDATE public.bookings
  SET    staff_metadata = CASE
           WHEN p_value IS NULL OR p_value = 'null'::jsonb
             THEN COALESCE(staff_metadata, '{}'::jsonb) - p_key
           ELSE COALESCE(staff_metadata, '{}'::jsonb) || jsonb_build_object(p_key, p_value)
         END
  WHERE  id = p_booking_id
    AND  company_id = public.current_staff_company_id()
    AND  (public.current_staff_can_manage()
          OR (public.current_staff_sees_guests()
              AND p_key = ANY (ARRAY['handover_vehicle_data', 'return_vehicle_data', 'handover_evidence_photos', 'return_evidence_photos',
                          'handed_over_extras', 'extras_returned', 'handover_express', 'handover_catch_up'])
              AND EXISTS (SELECT 1 FROM public.checklist_instances ci
                         WHERE ci.booking_id = p_booking_id AND ci.company_id = public.current_staff_company_id()
                           AND ci.checklist_type IN ('handover', 'pickup', 'return'))))
  RETURNING staff_metadata;
$function$;
REVOKE ALL ON FUNCTION public.patch_booking_staff_meta(uuid, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.patch_booking_staff_meta(uuid, text, jsonb) TO authenticated;

CREATE OR REPLACE FUNCTION public.patch_booking_staff_meta_keys(p_booking_id uuid, p_patch jsonb)
 RETURNS jsonb
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  UPDATE public.bookings
  SET    staff_metadata =
           (COALESCE(staff_metadata, '{}'::jsonb)
              - COALESCE(ARRAY(SELECT e.key FROM jsonb_each(p_patch) e WHERE e.value = 'null'::jsonb), '{}'::text[]))
           || COALESCE((SELECT jsonb_object_agg(e.key, e.value) FROM jsonb_each(p_patch) e WHERE e.value <> 'null'::jsonb), '{}'::jsonb)
  WHERE  id = p_booking_id
    AND  company_id = public.current_staff_company_id()
    AND  jsonb_typeof(p_patch) = 'object'
    AND  (public.current_staff_can_manage()
          OR (public.current_staff_sees_guests()
              AND NOT EXISTS (SELECT 1 FROM jsonb_object_keys(CASE WHEN jsonb_typeof(p_patch) = 'object' THEN p_patch ELSE '{}'::jsonb END) k
                               WHERE k <> ALL (ARRAY['handover_vehicle_data', 'return_vehicle_data', 'handover_evidence_photos', 'return_evidence_photos',
                          'handed_over_extras', 'extras_returned', 'handover_express', 'handover_catch_up']))
              AND EXISTS (SELECT 1 FROM public.checklist_instances ci
                         WHERE ci.booking_id = p_booking_id AND ci.company_id = public.current_staff_company_id()
                           AND ci.checklist_type IN ('handover', 'pickup', 'return'))))
  RETURNING staff_metadata;
$function$;
REVOKE ALL ON FUNCTION public.patch_booking_staff_meta_keys(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.patch_booking_staff_meta_keys(uuid, jsonb) TO authenticated;

-- ── 6. redacted booking functions (live 226) for every active staff member ──
CREATE OR REPLACE FUNCTION public.get_staff_booking_redacted(p_booking_id uuid)
 RETURNS TABLE(id uuid, company_id uuid, status text, pickup_at timestamp with time zone, return_at timestamp with time zone, vehicle_id uuid, notes text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select b.id, b.company_id, b.status::text, b.pickup_at, b.return_at, b.vehicle_id, b.notes
  from public.bookings b
  where b.id = p_booking_id
    and b.company_id = public.get_staff_company_id()
    and exists (
      select 1 from public.staff_profiles sp
      where sp.auth_user_id = auth.uid() and sp.active is true and sp.company_id = b.company_id
    );
$function$;

CREATE OR REPLACE FUNCTION public.list_staff_bookings_redacted()
 RETURNS TABLE(id uuid, company_id uuid, status text, pickup_at timestamp with time zone, return_at timestamp with time zone, vehicle_id uuid, notes text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select b.id, b.company_id, b.status::text, b.pickup_at, b.return_at, b.vehicle_id, b.notes
  from public.bookings b
  where b.company_id = public.get_staff_company_id()
    and exists (
      select 1 from public.staff_profiles sp
      where sp.auth_user_id = auth.uid() and sp.active is true and sp.company_id = b.company_id
    )
  order by b.pickup_at desc;
$function$;

-- ── 7. staff_booking_requests(): managers and handover staff ────────────────
CREATE OR REPLACE FUNCTION public.staff_booking_requests()
RETURNS SETOF public.booking_requests
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT r.*
    FROM public.booking_requests r
   WHERE r.company_id = public.current_staff_company_id()
     AND public.current_staff_sees_guests()
$$;
REVOKE ALL ON FUNCTION public.staff_booking_requests() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.staff_booking_requests() TO authenticated;

-- ── 8. base tables ──────────────────────────────────────────────────────────
DROP POLICY IF EXISTS bookings_staff_readonly ON public.bookings;
-- Managers read (the app's manager rule: admin or can_manage; bookings_manage_all needs can_manage).
DROP POLICY IF EXISTS bookings_managers_select ON public.bookings;
CREATE POLICY bookings_managers_select ON public.bookings
  FOR SELECT TO authenticated
  USING (company_id = (SELECT public.current_staff_company_id()) AND (SELECT public.current_staff_can_manage()));

DROP POLICY IF EXISTS booking_requests_select ON public.booking_requests;
CREATE POLICY booking_requests_select ON public.booking_requests
  FOR SELECT TO authenticated
  USING (company_id = (SELECT public.current_staff_company_id()) AND (SELECT public.current_staff_can_manage()));

DROP POLICY IF EXISTS "Staff read own company renters" ON public.booking_renters;
DROP POLICY IF EXISTS "Staff add own company renters"  ON public.booking_renters;
DROP POLICY IF EXISTS "Staff edit own company renters" ON public.booking_renters;
CREATE POLICY "Staff read own company renters" ON public.booking_renters
  FOR SELECT TO authenticated
  USING (company_id = (SELECT public.current_staff_company_id()) AND (SELECT public.current_staff_sees_guests()));
CREATE POLICY "Staff add own company renters" ON public.booking_renters
  FOR INSERT TO authenticated
  WITH CHECK (company_id = (SELECT public.current_staff_company_id()) AND (SELECT public.current_staff_sees_guests())
              AND public.staff_booking_in_company(booking_id, company_id));
CREATE POLICY "Staff edit own company renters" ON public.booking_renters
  FOR UPDATE TO authenticated
  USING      (company_id = (SELECT public.current_staff_company_id()) AND (SELECT public.current_staff_sees_guests()))
  WITH CHECK (company_id = (SELECT public.current_staff_company_id()) AND (SELECT public.current_staff_sees_guests()));

DROP POLICY IF EXISTS "Staff read own company drivers"   ON public.booking_drivers;
DROP POLICY IF EXISTS "Staff add own company drivers"    ON public.booking_drivers;
DROP POLICY IF EXISTS "Staff edit own company drivers"   ON public.booking_drivers;
DROP POLICY IF EXISTS "Staff delete own company drivers" ON public.booking_drivers;
CREATE POLICY "Staff read own company drivers" ON public.booking_drivers
  FOR SELECT TO authenticated
  USING (company_id = (SELECT public.current_staff_company_id()) AND (SELECT public.current_staff_sees_guests()));
CREATE POLICY "Staff add own company drivers" ON public.booking_drivers
  FOR INSERT TO authenticated
  WITH CHECK (company_id = (SELECT public.current_staff_company_id()) AND (SELECT public.current_staff_sees_guests())
              AND public.staff_booking_in_company(booking_id, company_id));
CREATE POLICY "Staff edit own company drivers" ON public.booking_drivers
  FOR UPDATE TO authenticated
  USING      (company_id = (SELECT public.current_staff_company_id()) AND (SELECT public.current_staff_sees_guests()))
  WITH CHECK (company_id = (SELECT public.current_staff_company_id()) AND (SELECT public.current_staff_sees_guests()));
CREATE POLICY "Staff delete own company drivers" ON public.booking_drivers
  FOR DELETE TO authenticated
  USING (company_id = (SELECT public.current_staff_company_id()) AND (SELECT public.current_staff_sees_guests()));

-- ── 9. other rules that looked at bookings themselves (live check 2027-01-01) ─
-- They asked "does this booking exist in my company?" by reading bookings as the caller, which
-- handover staff no longer can. Same question, asked through the checked functions.
CREATE OR REPLACE FUNCTION public.staff_booking_folder_ok(p_folder text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.bookings b
     WHERE b.id::text = p_folder
       AND b.company_id = public.current_staff_company_id()
  )
$$;
REVOKE ALL ON FUNCTION public.staff_booking_folder_ok(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.staff_booking_folder_ok(text) TO authenticated;

DROP POLICY IF EXISTS "Staff upload own company booking documents" ON storage.objects;
CREATE POLICY "Staff upload own company booking documents" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'booking-documents'
              AND (storage.foldername(name))[1] = (public.current_staff_company_id())::text
              AND public.staff_booking_folder_ok((storage.foldername(name))[2]));

DROP POLICY IF EXISTS booking_extras_staff_insert ON public.booking_extras;
CREATE POLICY booking_extras_staff_insert ON public.booking_extras
  FOR INSERT TO authenticated
  WITH CHECK (company_id = public.current_staff_company_id()
              AND public.staff_booking_in_company(booking_id, company_id));
DROP POLICY IF EXISTS booking_extras_staff_update ON public.booking_extras;
CREATE POLICY booking_extras_staff_update ON public.booking_extras
  FOR UPDATE TO authenticated
  USING      (company_id = public.current_staff_company_id())
  WITH CHECK (company_id = public.current_staff_company_id()
              AND public.staff_booking_in_company(booking_id, company_id));

-- ── 10. booking_deposit_request(): the handover's "Show payment QR" ─────────
CREATE OR REPLACE FUNCTION public.booking_deposit_request(p_booking_id uuid)
RETURNS TABLE (id uuid, number text, amount numeric, paid_amount numeric, currency text, method text, status text, kind text, created_at timestamptz)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT bp.id, bp.number::text, bp.amount, bp.paid_amount, bp.currency::text, bp.method::text, bp.status::text, bp.kind::text, bp.created_at
    FROM public.booking_payments bp
   WHERE bp.booking_id = p_booking_id
     AND bp.company_id = public.current_staff_company_id()
     AND bp.kind = 'deposit'
     AND public.current_staff_sees_guests()
   ORDER BY bp.created_at
$$;
REVOKE ALL ON FUNCTION public.booking_deposit_request(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.booking_deposit_request(uuid) TO authenticated;

-- ── 11. safety check ────────────────────────────────────────────────────────
-- Live check 2027-01-01: checklist_submissions, issues, photos and signatures are old tables the
-- app no longer uses; the listed invoker triggers run only on manager or nightly paths.
DO $$
DECLARE v_list text;
BEGIN
  SELECT string_agg(schemaname || '.' || tablename || ' / ' || policyname, ', ') INTO v_list
    FROM pg_policies
   WHERE (coalesce(qual, '') || coalesce(with_check, '')) ~* '\m(bookings|booking_requests|booking_renters|booking_drivers)\M'
     AND tablename NOT IN ('bookings', 'booking_requests', 'booking_renters', 'booking_drivers',
                           'checklist_submissions', 'issues', 'photos', 'signatures');
  IF v_list IS NOT NULL THEN
    RAISE EXCEPTION '248 stopped: rules still read bookings themselves: %', v_list;
  END IF;

  SELECT string_agg(DISTINCT p.proname, ', ') INTO v_list
    FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
    JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public' AND NOT t.tgisinternal AND NOT p.prosecdef
     AND p.prosrc ~* '\m(bookings|booking_requests|booking_renters|booking_drivers)\M'
     AND p.proname NOT IN ('bookings_no_overlap', 'sync_balance_invoice_sent', 'vehicles_block_delete_with_bookings');
  IF v_list IS NOT NULL THEN
    RAISE EXCEPTION '248 stopped: invoker triggers read bookings: %', v_list;
  END IF;
END $$;

COMMIT;
