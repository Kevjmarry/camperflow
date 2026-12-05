-- Migration 119: extras phase 6: catalogue photos, needs / not-with rules, approval of extras
--
-- 1. extras: photo_path (a picture in the public extra-photos bucket, under the company's folder),
--    requires (other extras that must be booked too), excludes (extras that can't be booked
--    together), needs_approval (e.g. early collection / late return: staff approve or decline).
--    A trigger keeps requires / excludes to existing extras of the same company, never the extra
--    itself and never both lists at once.
-- 2. Storage bucket extra-photos: public read (guests see the photos in the widget); managers
--    upload and delete only in their own company's folder. JPEG / PNG / WebP up to 2 MB.
-- 3. Booking requests are refused when the extras break the rules (a booked extra misses
--    something it needs, or two booked extras can't go together). Package contents count as booked.
--    Checked by a trigger on new requests, so submit_booking_request (116) stays as it is; the
--    error reaches the widget route as 'extras_rules'.
-- 4. extra_approvals: the decision (approved / declined with a reason) for an extra that needs
--    approval, on a request or on a booking (a decision on the request carries over to its
--    booking). No row = waiting. Staff of the company read; managers decide through
--    decide_extra_approval(). extra_approval_items() lists what needs approval on a request or a
--    booking, with the decisions.
-- 5. get_widget_request_options: the live definition (112) plus each extra's photo and rules, and
--    the names of extras the rules mention.
--
-- No service-role key. Rollback: supabase/rollback/119_rollback.sql

BEGIN;

-- ── 1. Columns and the rules guard ───────────────────────────────────────────
ALTER TABLE public.extras
  ADD COLUMN photo_path     text,
  ADD COLUMN requires       text[]  NOT NULL DEFAULT '{}',
  ADD COLUMN excludes       text[]  NOT NULL DEFAULT '{}',
  ADD COLUMN needs_approval boolean NOT NULL DEFAULT false;
ALTER TABLE public.extras
  ADD CONSTRAINT extras_photo_path_check
    CHECK (photo_path IS NULL OR (char_length(photo_path) <= 300 AND photo_path LIKE company_id::text || '/%')),
  ADD CONSTRAINT extras_rules_size_check
    CHECK (cardinality(requires) <= 20 AND cardinality(excludes) <= 20);

CREATE FUNCTION public.extras_rules_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  -- Only other extras of the same company are kept (a deleted or foreign id is dropped).
  NEW.requires := coalesce((SELECT array_agg(DISTINCT r ORDER BY r) FROM unnest(NEW.requires) r
                             WHERE r <> NEW.id AND EXISTS (SELECT 1 FROM public.extras x WHERE x.company_id = NEW.company_id AND x.id = r)), '{}');
  NEW.excludes := coalesce((SELECT array_agg(DISTINCT r ORDER BY r) FROM unnest(NEW.excludes) r
                             WHERE r <> NEW.id AND EXISTS (SELECT 1 FROM public.extras x WHERE x.company_id = NEW.company_id AND x.id = r)), '{}');
  IF NEW.requires && NEW.excludes THEN
    RAISE EXCEPTION 'An extra cannot both need and exclude the same extra' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER trg_extras_rules_guard
  BEFORE INSERT OR UPDATE OF requires, excludes ON public.extras
  FOR EACH ROW EXECUTE FUNCTION public.extras_rules_guard();

-- ── 2. Photos ────────────────────────────────────────────────────────────────
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('extra-photos', 'extra-photos', true, 2097152, ARRAY['image/jpeg', 'image/png', 'image/webp'])
ON CONFLICT (id) DO NOTHING;

CREATE POLICY "Staff read own company extra photos"
  ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'extra-photos' AND (storage.foldername(name))[1] = public.current_staff_company_id()::text);
CREATE POLICY "Managers upload own company extra photos"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'extra-photos' AND (storage.foldername(name))[1] = public.current_staff_company_id()::text
              AND public.current_staff_can_manage());
CREATE POLICY "Managers delete own company extra photos"
  ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'extra-photos' AND (storage.foldername(name))[1] = public.current_staff_company_id()::text
         AND public.current_staff_can_manage());

-- ── 3. Rules on new requests ─────────────────────────────────────────────────
-- The booked extras: standalone ones with a quantity above 0, plus the package's parts the guest
-- didn't leave out. Returns NULL when the rules are kept, otherwise what's wrong.
CREATE FUNCTION public.extras_rules_problem(p_company uuid, p_extras jsonb, p_package_id uuid, p_skip jsonb)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH sel AS (
    SELECT e.key AS id
      FROM jsonb_each(CASE WHEN jsonb_typeof(p_extras) = 'object' THEN p_extras ELSE '{}'::jsonb END) e
     WHERE jsonb_typeof(e.value) = 'number' AND (e.value)::numeric > 0
    UNION
    SELECT i.catalog_extra_id
      FROM public.booking_package_items i
     WHERE p_package_id IS NOT NULL AND i.package_id = p_package_id AND i.company_id = p_company
       AND i.catalog_extra_id IS NOT NULL
       AND NOT (coalesce(p_skip, '[]'::jsonb) ? i.catalog_extra_id)
  ),
  booked AS (
    SELECT x.id, x.requires, x.excludes FROM public.extras x JOIN sel ON sel.id = x.id WHERE x.company_id = p_company
  )
  SELECT coalesce(
    (SELECT jsonb_build_object('extra', b.id, 'needs', r)
       FROM booked b, unnest(b.requires) r
      WHERE r NOT IN (SELECT id FROM sel)
        AND EXISTS (SELECT 1 FROM public.extras x WHERE x.company_id = p_company AND x.id = r AND x.active)
      LIMIT 1),
    (SELECT jsonb_build_object('extra', b.id, 'conflicts', r)
       FROM booked b, unnest(b.excludes) r
      WHERE r IN (SELECT id FROM sel)
      LIMIT 1))
$$;
REVOKE ALL ON FUNCTION public.extras_rules_problem(uuid, jsonb, uuid, jsonb) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.booking_requests_extras_rules()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF public.extras_rules_problem(NEW.company_id, NEW.extras, NEW.package_id, NEW.package_skip) IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'CFEX1', MESSAGE = 'extras_rules';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.booking_requests_extras_rules() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER trg_booking_requests_extras_rules
  BEFORE INSERT ON public.booking_requests
  FOR EACH ROW EXECUTE FUNCTION public.booking_requests_extras_rules();

-- ── 4. Approvals ─────────────────────────────────────────────────────────────
CREATE TABLE public.extra_approvals (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  booking_id  uuid REFERENCES public.bookings(id) ON DELETE CASCADE,
  request_id  uuid REFERENCES public.booking_requests(id) ON DELETE CASCADE,
  extra_id    text NOT NULL CHECK (char_length(extra_id) BETWEEN 1 AND 100),
  status      text NOT NULL CHECK (status IN ('approved', 'declined')),
  note        text CHECK (note IS NULL OR char_length(note) <= 500),
  decided_by  uuid REFERENCES public.staff_profiles(profile_id) ON DELETE SET NULL,
  decided_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(booking_id, request_id) = 1),
  CHECK (status <> 'declined' OR char_length(btrim(coalesce(note, ''))) >= 3)
);
CREATE UNIQUE INDEX extra_approvals_booking ON public.extra_approvals (booking_id, extra_id) WHERE booking_id IS NOT NULL;
CREATE UNIQUE INDEX extra_approvals_request ON public.extra_approvals (request_id, extra_id) WHERE request_id IS NOT NULL;
CREATE INDEX extra_approvals_company ON public.extra_approvals (company_id);

ALTER TABLE public.extra_approvals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.extra_approvals FROM anon;
CREATE POLICY extra_approvals_staff_select ON public.extra_approvals
  FOR SELECT TO authenticated
  USING (company_id = public.current_staff_company_id());

-- What needs approval on a request or a booking, with the decisions. A booking's extras are its
-- saved lines (114) when it has any, otherwise those of the request it came from.
CREATE FUNCTION public.extra_approval_items(p_booking_id uuid DEFAULT NULL, p_request_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_company uuid := public.current_staff_company_id();
  v_req     record;
  v_req_id  uuid;
  v_ids     text[] := '{}';
  v_raw     text;
BEGIN
  IF v_company IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_allowed');
  END IF;
  IF num_nonnulls(p_booking_id, p_request_id) <> 1 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
  END IF;

  IF p_booking_id IS NOT NULL THEN
    SELECT b.staff_metadata -> 'booking_request' ->> 'request_id' INTO v_raw
      FROM public.bookings b WHERE b.id = p_booking_id AND b.company_id = v_company;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok', false, 'error', 'not_found');
    END IF;
    IF v_raw ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      v_req_id := v_raw::uuid;
    END IF;
    IF EXISTS (SELECT 1 FROM public.booking_extras l WHERE l.booking_id = p_booking_id AND l.company_id = v_company) THEN
      SELECT coalesce(array_agg(DISTINCT id), '{}') INTO v_ids FROM (
        SELECT l.catalog_extra_id AS id FROM public.booking_extras l
         WHERE l.booking_id = p_booking_id AND l.company_id = v_company AND l.kind = 'extra'
           AND l.quantity > 0 AND l.catalog_extra_id IS NOT NULL
        UNION
        SELECT i.catalog_extra_id FROM public.booking_extras l
          JOIN public.booking_package_items i ON i.package_id = l.charge_id AND i.company_id = v_company
         WHERE l.booking_id = p_booking_id AND l.company_id = v_company AND l.kind = 'package'
           AND i.catalog_extra_id IS NOT NULL) s;
    ELSIF v_req_id IS NOT NULL THEN
      p_request_id := v_req_id;
    END IF;
  ELSE
    v_req_id := p_request_id;
  END IF;

  IF p_request_id IS NOT NULL THEN
    SELECT r.extras, r.package_id, r.package_skip INTO v_req
      FROM public.booking_requests r WHERE r.id = p_request_id AND r.company_id = v_company;
    IF FOUND THEN
      SELECT coalesce(array_agg(DISTINCT id), '{}') INTO v_ids FROM (
        SELECT e.key AS id FROM jsonb_each(coalesce(v_req.extras, '{}'::jsonb)) e
         WHERE jsonb_typeof(e.value) = 'number' AND (e.value)::numeric > 0
        UNION
        SELECT i.catalog_extra_id FROM public.booking_package_items i
         WHERE v_req.package_id IS NOT NULL AND i.package_id = v_req.package_id AND i.company_id = v_company
           AND i.catalog_extra_id IS NOT NULL AND NOT (coalesce(v_req.package_skip, '[]'::jsonb) ? i.catalog_extra_id)) s;
    ELSIF p_booking_id IS NULL THEN
      RETURN jsonb_build_object('ok', false, 'error', 'not_found');
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'can_decide', public.current_staff_can_manage(),
    'items', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'extra_id', x.id, 'name', x.name, 'name_i18n', x.name_i18n,
               'status', coalesce(d.status, 'pending'), 'note', d.note, 'decided_at', d.decided_at,
               'decided_by_name', sp.name)
             ORDER BY x.sort_order, x.id)
        FROM public.extras x
        LEFT JOIN LATERAL (
          SELECT a.status, a.note, a.decided_at, a.decided_by FROM public.extra_approvals a
           WHERE a.company_id = v_company AND a.extra_id = x.id
             AND ((p_booking_id IS NOT NULL AND a.booking_id = p_booking_id) OR (v_req_id IS NOT NULL AND a.request_id = v_req_id))
           ORDER BY (a.booking_id IS NOT NULL) DESC, a.decided_at DESC LIMIT 1) d ON true
        LEFT JOIN public.staff_profiles sp ON sp.profile_id = d.decided_by
       WHERE x.company_id = v_company AND x.needs_approval AND x.id = ANY (v_ids)), '[]'::jsonb));
END;
$$;
REVOKE ALL ON FUNCTION public.extra_approval_items(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.extra_approval_items(uuid, uuid) TO authenticated;

-- Managers approve or decline (a reason is required to decline); a decision can be changed.
CREATE FUNCTION public.decide_extra_approval(p_booking_id uuid, p_request_id uuid, p_extra_id text, p_status text, p_note text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_company uuid := public.current_staff_company_id();
  v_profile uuid;
  v_note    text := nullif(btrim(coalesce(p_note, '')), '');
BEGIN
  IF v_company IS NULL OR NOT public.current_staff_can_manage() THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_allowed');
  END IF;
  IF num_nonnulls(p_booking_id, p_request_id) <> 1 OR coalesce(p_status, '') NOT IN ('approved', 'declined')
     OR char_length(coalesce(v_note, '')) > 500 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
  END IF;
  IF p_status = 'declined' AND char_length(coalesce(v_note, '')) < 3 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'note_required');
  END IF;
  IF (p_booking_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.bookings b WHERE b.id = p_booking_id AND b.company_id = v_company))
     OR (p_request_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.booking_requests r WHERE r.id = p_request_id AND r.company_id = v_company))
     OR NOT EXISTS (SELECT 1 FROM public.extras x WHERE x.company_id = v_company AND x.id = p_extra_id AND x.needs_approval) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  SELECT profile_id INTO v_profile FROM public.staff_profiles WHERE auth_user_id = auth.uid();

  IF p_booking_id IS NOT NULL THEN
    INSERT INTO public.extra_approvals (company_id, booking_id, extra_id, status, note, decided_by)
    VALUES (v_company, p_booking_id, p_extra_id, p_status, v_note, v_profile)
    ON CONFLICT (booking_id, extra_id) WHERE booking_id IS NOT NULL
    DO UPDATE SET status = EXCLUDED.status, note = EXCLUDED.note, decided_by = EXCLUDED.decided_by, decided_at = now();
  ELSE
    INSERT INTO public.extra_approvals (company_id, request_id, extra_id, status, note, decided_by)
    VALUES (v_company, p_request_id, p_extra_id, p_status, v_note, v_profile)
    ON CONFLICT (request_id, extra_id) WHERE request_id IS NOT NULL
    DO UPDATE SET status = EXCLUDED.status, note = EXCLUDED.note, decided_by = EXCLUDED.decided_by, decided_at = now();
  END IF;
  RETURN jsonb_build_object('ok', true);
END;
$$;
REVOKE ALL ON FUNCTION public.decide_extra_approval(uuid, uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.decide_extra_approval(uuid, uuid, text, text, text) TO authenticated;

-- ── 5. Widget options: + photo and rules (112 definition otherwise unchanged) ─
CREATE OR REPLACE FUNCTION public.get_widget_request_options(p_company_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH cs AS (
    SELECT id, widget_vehicle_ids
    FROM   public.company_settings
    WHERE  id = p_company_id
      AND  widget_public_enabled = true
      AND  booking_requests_enabled = true
      AND  public.company_has_addon(id, 'online_booking')
  ),
  veh AS (
    SELECT v.id, v.seats
    FROM   public.vehicles v
    JOIN   cs ON v.company_id = cs.id
    WHERE  cs.widget_vehicle_ids IS NULL
       OR  cardinality(cs.widget_vehicle_ids) = 0
       OR  v.id = ANY (cs.widget_vehicle_ids)
  ),
  catalog AS (
    SELECT x.* FROM public.extras x JOIN cs ON x.company_id = cs.id
    WHERE  x.active AND x.selectable_by IN ('guest', 'both')
  ),
  off AS (
    SELECT o.charge_id, jsonb_agg(o.vehicle_id) AS vehicles
    FROM   public.booking_charge_overrides o
    JOIN   cs ON o.company_id = cs.id
    WHERE  o.disabled AND o.vehicle_id IN (SELECT id FROM veh)
    GROUP  BY o.charge_id
  )
  SELECT jsonb_build_object(
    'categories', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('id', k.id, 'name_i18n', k.name_i18n) ORDER BY k.sort_order, k.created_at)
      FROM public.extra_categories k WHERE k.company_id = cs.id), '[]'::jsonb),
    'extras', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'catalog_extra_id', c.catalog_extra_id,
               'name', cat.name,
               'name_i18n', cat.name_i18n,
               'description_i18n', cat.description_i18n,
               'category_id', cat.category_id,
               'item_type', cat.item_type,
               'required', cat.required,
               'default_selected', cat.default_selected,
               'per_person', c.per_person,
               'max_quantity', c.max_quantity,
               'disabled_for', COALESCE(off.vehicles, '[]'::jsonb),
               'photo_path', cat.photo_path,
               'requires', to_jsonb(cat.requires),
               'excludes', to_jsonb(cat.excludes),
               'needs_approval', cat.needs_approval)
             ORDER BY cat.sort_order, c.sort_order, c.created_at)
      FROM   public.booking_charges c
      JOIN   catalog cat ON cat.id = c.catalog_extra_id
      LEFT JOIN off ON off.charge_id = c.id
      WHERE  c.company_id = cs.id AND c.kind = 'extra' AND c.active), '[]'::jsonb),
    'packages', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'id', c.id,
               'name_i18n', c.name_i18n,
               'description_i18n', c.description_i18n,
               'disabled_for', COALESCE(off.vehicles, '[]'::jsonb),
               'items', COALESCE((
                 SELECT jsonb_agg(jsonb_build_object('catalog_extra_id', i.catalog_extra_id, 'quantity', i.quantity,
                                                     'included_units', i.included_units, 'extension_amount', i.extension_amount,
                                                     'per_person', i.per_person, 'optional', i.optional))
                 FROM public.booking_package_items i WHERE i.package_id = c.id AND i.company_id = cs.id), '[]'::jsonb))
             ORDER BY c.sort_order, c.created_at)
      FROM   public.booking_charges c
      LEFT JOIN off ON off.charge_id = c.id
      WHERE  c.company_id = cs.id AND c.kind = 'package' AND c.active), '[]'::jsonb),
    'seats', COALESCE((
      SELECT jsonb_object_agg(v.id, v.seats) FROM veh v WHERE v.seats IS NOT NULL), '{}'::jsonb),
    'held', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('vehicle_id', r.vehicle_id, 'pickup_date', r.pickup_date, 'return_date', r.return_date)
             ORDER BY r.pickup_date)
      FROM   public.booking_requests r
      WHERE  r.company_id = cs.id
        AND  r.vehicle_id IN (SELECT id FROM veh)
        AND  r.return_date >= current_date - 1
        AND  (r.status = 'confirmed' OR (r.status = 'pending' AND r.expires_at > now()))), '[]'::jsonb),
    -- 119: names of the active extras that the guest extras' rules mention (also staff-only ones).
    'rule_names', COALESCE((
      SELECT jsonb_object_agg(x.id, jsonb_build_object('name', x.name, 'name_i18n', x.name_i18n))
      FROM   public.extras x
      WHERE  x.company_id = cs.id AND x.active
        AND  x.id IN (SELECT unnest(cat.requires || cat.excludes) FROM catalog cat)), '{}'::jsonb)
  )
  FROM cs
$$;
REVOKE ALL ON FUNCTION public.get_widget_request_options(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_widget_request_options(uuid) TO anon, authenticated;

COMMIT;
