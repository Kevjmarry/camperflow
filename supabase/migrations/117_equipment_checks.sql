-- Migration 117: equipment in checklists and returns (extras phase 5)
--
-- What it adds:
-- 1. booking_equipment_checks: per booking, what staff ticked at handover and how each item came
--    back at return (ok / damaged / missing, with a note; for counted items how many are missing).
--    Written only by record_equipment_check(); staff read their own company's rows.
-- 2. booking_equipment_items(booking): the booking's equipment list for the checklists and the
--    contract, built from its saved extras (migration 114) with the same demand rule as the
--    reservations (migration 116): every booked extra marked "on checklist", with its quantity,
--    its parts, and for tracked items the reserved unit (label, serial). Plus the checks so far.
-- 3. record_equipment_check(...): saves one tick / return result. Refused once the stage's
--    checklist is completed (like migration 080; reopening unlocks). A tracked unit that comes back
--    damaged or missing is blocked automatically (reason = booking number and note) and unblocked
--    again if staff correct the result before completing.
--
-- Access: staff of the booking's company only; anon gets nothing. No service-role key.
-- Rollback: supabase/rollback/117_rollback.sql

BEGIN;

CREATE TABLE public.booking_equipment_checks (
  id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id       uuid        NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  booking_id       uuid        NOT NULL REFERENCES public.bookings(id) ON DELETE CASCADE,
  stage            text        NOT NULL CHECK (stage IN ('handover', 'return')),
  item_key         text        NOT NULL CHECK (char_length(item_key) BETWEEN 3 AND 150),
  extra_id         text        NOT NULL CHECK (char_length(extra_id) BETWEEN 1 AND 100),
  unit_id          uuid        REFERENCES public.extra_units(id) ON DELETE SET NULL,
  status           text        NOT NULL CHECK (status IN ('ok', 'damaged', 'missing')),
  missing_quantity integer     CHECK (missing_quantity IS NULL OR missing_quantity BETWEEN 1 AND 9999),
  note             text        CHECK (note IS NULL OR char_length(note) BETWEEN 3 AND 500),
  auto_blocked     boolean     NOT NULL DEFAULT false,
  checked_by       uuid        REFERENCES public.staff_profiles(profile_id) ON DELETE SET NULL,
  checked_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (booking_id, stage, item_key),
  CHECK (stage = 'return' OR status = 'ok'),
  CHECK (status = 'ok' OR note IS NOT NULL),
  CHECK (missing_quantity IS NULL OR status = 'missing')
);
CREATE INDEX booking_equipment_checks_company ON public.booking_equipment_checks (company_id);

ALTER TABLE public.booking_equipment_checks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.booking_equipment_checks FROM anon, authenticated;
GRANT SELECT ON public.booking_equipment_checks TO authenticated;
CREATE POLICY booking_equipment_checks_staff_select ON public.booking_equipment_checks
  FOR SELECT TO authenticated
  USING (company_id = public.current_staff_company_id());

-- ── The booking's equipment list ─────────────────────────────────────────────

CREATE FUNCTION public.booking_equipment_items(p_booking_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_company uuid := public.current_staff_company_id();
  b         record;
  v_tz      text;
  v_extras  jsonb;
  v_pkg     uuid;
  v_demand  jsonb;
  v_items   jsonb := '[]'::jsonb;
  v_checks  jsonb;
  v_lines   boolean;
  x         record;
  h         record;
  v_held    integer;
BEGIN
  IF v_company IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_allowed');
  END IF;
  SELECT bk.id, bk.booking_number, bk.pickup_at, bk.return_at, bk.adults, bk.children, bk.package_skip INTO b
    FROM public.bookings bk WHERE bk.id = p_booking_id AND bk.company_id = v_company;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  SELECT EXISTS (SELECT 1 FROM public.booking_extras l WHERE l.booking_id = b.id AND l.company_id = v_company) INTO v_lines;
  SELECT coalesce(jsonb_object_agg(l.catalog_extra_id, l.quantity + l.included_quantity), '{}'::jsonb)
    INTO v_extras
    FROM public.booking_extras l
   WHERE l.booking_id = b.id AND l.company_id = v_company AND l.kind = 'extra' AND l.catalog_extra_id IS NOT NULL;
  SELECT l.charge_id INTO v_pkg FROM public.booking_extras l
   WHERE l.booking_id = b.id AND l.company_id = v_company AND l.kind = 'package' LIMIT 1;

  SELECT coalesce(nullif(cs.company_timezone, ''), 'UTC') INTO v_tz FROM public.company_settings cs WHERE cs.id = v_company;
  BEGIN
    PERFORM now() AT TIME ZONE v_tz;
  EXCEPTION WHEN others THEN
    v_tz := 'UTC';
  END;
  v_demand := public.equipment_demand(
    v_company, v_extras, v_pkg,
    CASE WHEN jsonb_typeof(b.package_skip) = 'array' THEN b.package_skip ELSE '[]'::jsonb END,
    coalesce(b.adults, 0) + coalesce(b.children, 0),
    CASE WHEN b.pickup_at IS NULL OR b.return_at IS NULL THEN 0 ELSE
      public.equipment_units(v_company, (b.pickup_at AT TIME ZONE v_tz)::date,
                             greatest((b.return_at AT TIME ZONE v_tz)::date, (b.pickup_at AT TIME ZONE v_tz)::date + 1)) END);

  FOR x IN
    SELECT e.id, e.name, e.name_i18n, e.components, e.item_type,
           coalesce((d.value ->> 'package')::integer, 0) + coalesce((d.value ->> 'standalone')::integer, 0) AS qty,
           coalesce((d.value ->> 'package')::integer, 0) > 0 AS in_package
      FROM jsonb_each(v_demand) d
      JOIN public.extras e ON e.company_id = v_company AND e.id = d.key
     WHERE e.on_checklist
     ORDER BY e.sort_order, e.created_at, e.id
  LOOP
    CONTINUE WHEN x.qty <= 0;
    v_held := 0;
    FOR h IN
      SELECT eh.id, eh.unit_id, eh.source, u.label, u.serial
        FROM public.equipment_holds eh
        JOIN public.extra_units u ON u.id = eh.unit_id
       WHERE eh.booking_id = b.id AND eh.company_id = v_company AND eh.extra_id = x.id
       ORDER BY u.sort_order, u.label, eh.id
    LOOP
      v_held := v_held + 1;
      v_items := v_items || jsonb_build_array(jsonb_build_object(
        'key', 'hold:' || h.id, 'extra_id', x.id, 'name', x.name, 'name_i18n', x.name_i18n, 'components', x.components,
        'item_type', x.item_type, 'quantity', 1, 'unit_id', h.unit_id, 'unit_label', h.label, 'serial', h.serial,
        'source', h.source));
    END LOOP;
    IF x.qty > v_held THEN
      v_items := v_items || jsonb_build_array(jsonb_build_object(
        'key', 'extra:' || x.id, 'extra_id', x.id, 'name', x.name, 'name_i18n', x.name_i18n, 'components', x.components,
        'item_type', x.item_type, 'quantity', x.qty - v_held, 'unit_id', NULL, 'unit_label', NULL, 'serial', NULL,
        'source', CASE WHEN x.in_package THEN 'package' ELSE 'standalone' END));
    END IF;
  END LOOP;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'stage', c.stage, 'item_key', c.item_key, 'status', c.status, 'missing_quantity', c.missing_quantity,
           'note', c.note, 'auto_blocked', c.auto_blocked, 'checked_at', c.checked_at, 'checked_by_name', sp.name)
           ORDER BY c.checked_at), '[]'::jsonb)
    INTO v_checks
    FROM public.booking_equipment_checks c
    LEFT JOIN public.staff_profiles sp ON sp.profile_id = c.checked_by
   WHERE c.booking_id = b.id AND c.company_id = v_company;

  RETURN jsonb_build_object('ok', true, 'has_lines', v_lines, 'booking_number', b.booking_number,
                            'items', v_items, 'checks', v_checks);
END $$;
REVOKE ALL ON FUNCTION public.booking_equipment_items(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.booking_equipment_items(uuid) TO authenticated;

-- ── Save a handover tick / return result ─────────────────────────────────────

CREATE FUNCTION public.record_equipment_check(
  p_booking_id uuid, p_stage text, p_item_key text, p_status text,
  p_missing_quantity integer DEFAULT NULL, p_note text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_company uuid := public.current_staff_company_id();
  v_note    text := nullif(btrim(coalesce(p_note, '')), '');
  v_staff   uuid;
  b         record;
  v_extra   text;
  v_unit    uuid;
  v_hold    uuid;
  v_prev    record;
  v_auto    boolean := false;
  v_missing integer;
BEGIN
  IF v_company IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_allowed');
  END IF;
  SELECT bk.id, bk.booking_number INTO b FROM public.bookings bk WHERE bk.id = p_booking_id AND bk.company_id = v_company;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  IF p_stage IS NULL OR p_stage NOT IN ('handover', 'return') OR p_item_key IS NULL OR char_length(p_item_key) > 150 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
  END IF;
  -- Locked once the stage's checklist is completed (reopening it unlocks).
  IF EXISTS (SELECT 1 FROM public.checklist_instances ci
              WHERE ci.booking_id = b.id AND ci.status = 'completed'
                AND ((p_stage = 'handover' AND ci.checklist_type IN ('handover', 'pickup'))
                  OR (p_stage = 'return' AND ci.checklist_type = 'return'))) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'locked');
  END IF;

  -- The item: a reserved unit of this booking, or an extra of this company.
  IF p_item_key LIKE 'hold:%' THEN
    BEGIN
      v_hold := substr(p_item_key, 6)::uuid;
    EXCEPTION WHEN others THEN
      RETURN jsonb_build_object('ok', false, 'error', 'invalid_item');
    END;
    SELECT eh.extra_id, eh.unit_id INTO v_extra, v_unit FROM public.equipment_holds eh
     WHERE eh.id = v_hold AND eh.booking_id = b.id AND eh.company_id = v_company;
    IF NOT FOUND OR v_unit IS NULL THEN
      RETURN jsonb_build_object('ok', false, 'error', 'invalid_item');
    END IF;
  ELSIF p_item_key LIKE 'extra:%' THEN
    SELECT e.id INTO v_extra FROM public.extras e WHERE e.company_id = v_company AND e.id = substr(p_item_key, 7);
    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok', false, 'error', 'invalid_item');
    END IF;
  ELSE
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_item');
  END IF;

  SELECT c.auto_blocked, c.unit_id INTO v_prev FROM public.booking_equipment_checks c
   WHERE c.booking_id = b.id AND c.stage = p_stage AND c.item_key = p_item_key;

  -- Cleared (a tick taken back): remove it, and undo our own block.
  IF p_status IS NULL THEN
    IF coalesce(v_prev.auto_blocked, false) AND v_prev.unit_id IS NOT NULL THEN
      UPDATE public.extra_units SET status = 'available', block_reason = NULL
       WHERE id = v_prev.unit_id AND company_id = v_company AND status = 'blocked';
    END IF;
    DELETE FROM public.booking_equipment_checks WHERE booking_id = b.id AND stage = p_stage AND item_key = p_item_key;
    RETURN jsonb_build_object('ok', true);
  END IF;

  IF p_status NOT IN ('ok', 'damaged', 'missing') OR (p_stage = 'handover' AND p_status <> 'ok') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
  END IF;
  IF p_status <> 'ok' AND (v_note IS NULL OR char_length(v_note) NOT BETWEEN 3 AND 500) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'note_required');
  END IF;
  IF p_status = 'ok' THEN
    v_note := NULL;
  END IF;
  v_missing := CASE WHEN p_status = 'missing' AND v_unit IS NULL THEN p_missing_quantity END;
  IF v_missing IS NOT NULL AND v_missing NOT BETWEEN 1 AND 9999 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
  END IF;

  -- A tracked unit back damaged or missing is blocked; corrected to ok, our block is undone.
  IF p_stage = 'return' AND p_status IN ('damaged', 'missing') AND v_unit IS NOT NULL THEN
    UPDATE public.extra_units
       SET status = 'blocked', block_reason = left(coalesce(b.booking_number, 'booking') || ': ' || v_note, 500)
     WHERE id = v_unit AND company_id = v_company AND status = 'available';
    v_auto := FOUND OR coalesce(v_prev.auto_blocked, false);
    IF coalesce(v_prev.auto_blocked, false) AND NOT FOUND THEN
      UPDATE public.extra_units SET block_reason = left(coalesce(b.booking_number, 'booking') || ': ' || v_note, 500)
       WHERE id = v_unit AND company_id = v_company AND status = 'blocked';
    END IF;
  ELSIF coalesce(v_prev.auto_blocked, false) AND v_prev.unit_id IS NOT NULL THEN
    UPDATE public.extra_units SET status = 'available', block_reason = NULL
     WHERE id = v_prev.unit_id AND company_id = v_company AND status = 'blocked';
  END IF;

  SELECT sp.profile_id INTO v_staff FROM public.staff_profiles sp
   WHERE sp.auth_user_id = auth.uid() AND sp.company_id = v_company LIMIT 1;

  INSERT INTO public.booking_equipment_checks
    (company_id, booking_id, stage, item_key, extra_id, unit_id, status, missing_quantity, note, auto_blocked, checked_by, checked_at)
  VALUES (v_company, b.id, p_stage, p_item_key, v_extra, v_unit, p_status, v_missing, v_note, v_auto, v_staff, now())
  ON CONFLICT (booking_id, stage, item_key) DO UPDATE
    SET extra_id = EXCLUDED.extra_id, unit_id = EXCLUDED.unit_id, status = EXCLUDED.status,
        missing_quantity = EXCLUDED.missing_quantity, note = EXCLUDED.note, auto_blocked = EXCLUDED.auto_blocked,
        checked_by = EXCLUDED.checked_by, checked_at = EXCLUDED.checked_at;
  RETURN jsonb_build_object('ok', true, 'blocked', v_auto);
END $$;
REVOKE ALL ON FUNCTION public.record_equipment_check(uuid, text, text, text, integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_equipment_check(uuid, text, text, text, integer, text) TO authenticated;

COMMIT;
