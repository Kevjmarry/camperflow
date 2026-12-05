-- Migration 112: extras catalogue, pricing models and package rules (extras system, phases 1+2)
--
-- What it adds:
-- 1. extra_categories: a company's own groups for extras (name per language, order).
-- 2. extras: the catalogue as a table (was the company_settings.extras_catalog JSON list).
--    Per item: name / description per language, category, type (tracked device, counted item,
--    consumable, service, upgrade), components (e.g. a console's controllers and cables), who can
--    pick it (guest, staff, both), required, preselected, shown on checklists, active, order.
--    Key: (company_id, id). Ids stay the catalogue's existing text ids, so booking_charges,
--    booking_package_items and checklist history (staff_metadata) keep pointing at the same items.
--    Every company's JSON items are copied in. A trigger keeps the JSON list in step with the
--    table, so the readers that still use it (checklists, demo data) work unchanged.
-- 3. booking_charges: calc 'free'; per_person (amount × passengers); vat_rate; min_amount /
--    max_amount per line.
-- 4. booking_package_items: included_units (e.g. the first 10 nights; NULL = whole rental),
--    extension_amount (price per night/day after that, per piece), per_person (quantity ×
--    passengers, e.g. towels), optional (the guest may leave it out).
-- 5. booking_requests: adults, children (guests); package_skip (package parts the guest left out
--    or did not extend, catalogue ids).
-- 6. Widget functions — each is the live definition (101 / 105) with these changes only:
--    get_widget_pricing          + the new charge and package item fields
--    get_widget_request_options  extras from the extras table (only guest-selectable, active),
--                                + categories, description, type, required, preselected,
--                                + the new package item fields, + seats per vehicle
--    submit_booking_request      + p_adults, p_children, p_package_skip: guests must be 1–99
--                                adults and 0–99 children, together at most the vehicle's seats
--                                ('too_many_guests'); package_skip only with a package.
--
-- Access: extras / extra_categories like booking_charges (094): staff read their own company's
-- rows, only managers write, anon nothing. The sync trigger runs as definer and only ever writes
-- the row's own company. No service-role key.
--
-- Rollback: supabase/rollback/112_rollback.sql

BEGIN;

-- ── 1. Categories ────────────────────────────────────────────────────────────

CREATE TABLE public.extra_categories (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid        NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  name_i18n   jsonb       NOT NULL CHECK (jsonb_typeof(name_i18n) = 'object'),
  sort_order  integer     NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_extra_categories_company_id ON public.extra_categories(company_id);

-- ── 2. Extras ────────────────────────────────────────────────────────────────

CREATE TABLE public.extras (
  id               text        NOT NULL DEFAULT gen_random_uuid()::text CHECK (char_length(id) BETWEEN 1 AND 100),
  company_id       uuid        NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  category_id      uuid        REFERENCES public.extra_categories(id) ON DELETE SET NULL,
  name             text        NOT NULL DEFAULT '',          -- legacy fallback from the JSON list
  name_i18n        jsonb       NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(name_i18n) = 'object'),
  description_i18n jsonb       CHECK (description_i18n IS NULL OR jsonb_typeof(description_i18n) = 'object'),
  item_type        text        NOT NULL DEFAULT 'counted'
                               CHECK (item_type IN ('tracked', 'counted', 'consumable', 'service', 'upgrade')),
  components       jsonb       NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(components) = 'array'),
  selectable_by    text        NOT NULL DEFAULT 'both' CHECK (selectable_by IN ('guest', 'staff', 'both')),
  required         boolean     NOT NULL DEFAULT false,
  default_selected boolean     NOT NULL DEFAULT false,
  on_checklist     boolean     NOT NULL DEFAULT true,
  active           boolean     NOT NULL DEFAULT true,
  sort_order       integer     NOT NULL DEFAULT 0,
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id)
);
CREATE INDEX idx_extras_category_id ON public.extras(category_id);

-- Copy every company's JSON catalogue (order kept).
INSERT INTO public.extras (id, company_id, name, name_i18n, active, sort_order)
SELECT e->>'id', cs.id, coalesce(e->>'name', ''),
       CASE WHEN jsonb_typeof(e->'name_i18n') = 'object' THEN e->'name_i18n' ELSE '{}'::jsonb END,
       coalesce((e->>'active')::boolean, true), (n - 1)::integer
FROM   public.company_settings cs
CROSS  JOIN LATERAL jsonb_array_elements(cs.extras_catalog) WITH ORDINALITY AS x(e, n)
WHERE  jsonb_typeof(cs.extras_catalog) = 'array'
  AND  coalesce(e->>'id', '') <> ''
  AND  char_length(e->>'id') <= 100
  AND  EXISTS (SELECT 1 FROM public.companies c WHERE c.id = cs.id)
ON CONFLICT (company_id, id) DO NOTHING;

-- Keep company_settings.extras_catalog in step with the table (same JSON shape as before).
CREATE FUNCTION public.sync_extras_catalog_json()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_company uuid := coalesce(NEW.company_id, OLD.company_id);
BEGIN
  UPDATE public.company_settings cs
     SET extras_catalog = (
       SELECT jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name, 'name_i18n', x.name_i18n, 'active', x.active)
                        ORDER BY x.sort_order, x.created_at)
       FROM public.extras x WHERE x.company_id = v_company)
   WHERE cs.id = v_company;
  IF TG_OP = 'UPDATE' AND OLD.company_id IS DISTINCT FROM NEW.company_id THEN
    UPDATE public.company_settings cs
       SET extras_catalog = (
         SELECT jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name, 'name_i18n', x.name_i18n, 'active', x.active)
                          ORDER BY x.sort_order, x.created_at)
         FROM public.extras x WHERE x.company_id = OLD.company_id)
     WHERE cs.id = OLD.company_id;
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.sync_extras_catalog_json() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER extras_sync_catalog_json
  AFTER INSERT OR UPDATE OR DELETE ON public.extras
  FOR EACH ROW EXECUTE FUNCTION public.sync_extras_catalog_json();

-- ── Access (like 094) ────────────────────────────────────────────────────────

ALTER TABLE public.extra_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.extras           ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.extra_categories, public.extras FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.extra_categories, public.extras TO authenticated;

CREATE POLICY extra_categories_staff_select ON public.extra_categories
  FOR SELECT TO authenticated
  USING (company_id = public.current_staff_company_id());
CREATE POLICY extra_categories_manager_insert ON public.extra_categories
  FOR INSERT TO authenticated
  WITH CHECK (company_id = public.current_staff_company_id() AND public.current_staff_can_manage());
CREATE POLICY extra_categories_manager_update ON public.extra_categories
  FOR UPDATE TO authenticated
  USING      (company_id = public.current_staff_company_id() AND public.current_staff_can_manage())
  WITH CHECK (company_id = public.current_staff_company_id() AND public.current_staff_can_manage());
CREATE POLICY extra_categories_manager_delete ON public.extra_categories
  FOR DELETE TO authenticated
  USING (company_id = public.current_staff_company_id() AND public.current_staff_can_manage());

CREATE POLICY extras_staff_select ON public.extras
  FOR SELECT TO authenticated
  USING (company_id = public.current_staff_company_id());
-- The category, when set, must be one of the same company's.
CREATE POLICY extras_manager_insert ON public.extras
  FOR INSERT TO authenticated
  WITH CHECK (
    company_id = public.current_staff_company_id() AND public.current_staff_can_manage()
    AND (category_id IS NULL OR EXISTS (SELECT 1 FROM public.extra_categories c
                                         WHERE c.id = category_id AND c.company_id = extras.company_id)));
CREATE POLICY extras_manager_update ON public.extras
  FOR UPDATE TO authenticated
  USING (company_id = public.current_staff_company_id() AND public.current_staff_can_manage())
  WITH CHECK (
    company_id = public.current_staff_company_id() AND public.current_staff_can_manage()
    AND (category_id IS NULL OR EXISTS (SELECT 1 FROM public.extra_categories c
                                         WHERE c.id = category_id AND c.company_id = extras.company_id)));
CREATE POLICY extras_manager_delete ON public.extras
  FOR DELETE TO authenticated
  USING (company_id = public.current_staff_company_id() AND public.current_staff_can_manage());

-- ── 3. Pricing models on booking_charges ─────────────────────────────────────

DO $$
DECLARE c record;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
     WHERE conrelid = 'public.booking_charges'::regclass AND contype = 'c'
       AND pg_get_constraintdef(oid) ILIKE '%calc%per_booking%per_unit%percent%'
       AND pg_get_constraintdef(oid) NOT ILIKE '%amount%'
  LOOP
    EXECUTE format('ALTER TABLE public.booking_charges DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;

ALTER TABLE public.booking_charges
  ADD CONSTRAINT booking_charges_calc_check CHECK (calc IN ('per_booking', 'per_unit', 'percent', 'free')),
  ADD COLUMN per_person boolean       NOT NULL DEFAULT false,
  ADD COLUMN vat_rate   numeric(5,2)  CHECK (vat_rate IS NULL OR (vat_rate >= 0 AND vat_rate <= 100)),
  ADD COLUMN min_amount numeric(10,2) CHECK (min_amount IS NULL OR min_amount >= 0),
  ADD COLUMN max_amount numeric(10,2) CHECK (max_amount IS NULL OR max_amount >= 0),
  ADD CONSTRAINT booking_charges_min_max CHECK (min_amount IS NULL OR max_amount IS NULL OR min_amount <= max_amount);

-- ── 4. Package rules ─────────────────────────────────────────────────────────

ALTER TABLE public.booking_package_items
  ADD COLUMN included_units   integer       CHECK (included_units IS NULL OR included_units >= 1),
  ADD COLUMN extension_amount numeric(10,2) CHECK (extension_amount IS NULL OR extension_amount >= 0),
  ADD COLUMN per_person       boolean       NOT NULL DEFAULT false,
  ADD COLUMN optional         boolean       NOT NULL DEFAULT false;

-- ── 5. Guests and package choices on requests ────────────────────────────────

ALTER TABLE public.booking_requests
  ADD COLUMN adults       smallint CHECK (adults IS NULL OR adults BETWEEN 1 AND 99),
  ADD COLUMN children     smallint CHECK (children IS NULL OR children BETWEEN 0 AND 99),
  ADD COLUMN package_skip jsonb    NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(package_skip) = 'array');

-- ── 6a. get_widget_pricing (101 + new fields) ────────────────────────────────

CREATE OR REPLACE FUNCTION public.get_widget_pricing(p_company_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH cs AS (
    SELECT id, booking_price_unit, booking_currency, widget_vehicle_ids
    FROM   public.company_settings
    WHERE  id = p_company_id
      AND  widget_public_enabled = true
      AND  widget_show_prices = true
      AND  public.company_has_addon(id, 'online_booking')
  ),
  veh AS (
    SELECT v.id
    FROM   public.vehicles v
    JOIN   cs ON v.company_id = cs.id
    WHERE  cs.widget_vehicle_ids IS NULL
       OR  cardinality(cs.widget_vehicle_ids) = 0
       OR  v.id = ANY (cs.widget_vehicle_ids)
  )
  SELECT jsonb_build_object(
    'unit',     cs.booking_price_unit,
    'currency', cs.booking_currency,
    'seasons', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('id', s.id, 'start_date', s.start_date, 'end_date', s.end_date,
                                          'min_nights', s.min_nights) ORDER BY s.start_date)
      FROM public.rate_seasons s WHERE s.company_id = cs.id), '[]'::jsonb),
    'rates', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('vehicle_id', r.vehicle_id, 'season_id', r.season_id,
                                          'price', r.price, 'min_nights', r.min_nights))
      FROM public.vehicle_rates r WHERE r.company_id = cs.id AND r.vehicle_id IN (SELECT id FROM veh)), '[]'::jsonb),
    'charges', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('id', c.id, 'kind', c.kind, 'catalog_extra_id', c.catalog_extra_id,
                                          'name_i18n', c.name_i18n, 'description_i18n', c.description_i18n,
                                          'calc', c.calc, 'amount', c.amount, 'max_quantity', c.max_quantity,
                                          'per_person', c.per_person, 'vat_rate', c.vat_rate,
                                          'min_amount', c.min_amount, 'max_amount', c.max_amount)
                       ORDER BY c.sort_order, c.created_at)
      FROM public.booking_charges c WHERE c.company_id = cs.id AND c.active), '[]'::jsonb),
    'overrides', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('charge_id', o.charge_id, 'vehicle_id', o.vehicle_id,
                                          'disabled', o.disabled, 'amount', o.amount))
      FROM public.booking_charge_overrides o WHERE o.company_id = cs.id AND o.vehicle_id IN (SELECT id FROM veh)), '[]'::jsonb),
    'package_items', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('package_id', i.package_id, 'catalog_extra_id', i.catalog_extra_id,
                                          'quantity', i.quantity, 'included_units', i.included_units,
                                          'extension_amount', i.extension_amount, 'per_person', i.per_person,
                                          'optional', i.optional))
      FROM public.booking_package_items i WHERE i.company_id = cs.id), '[]'::jsonb)
  )
  FROM cs
$$;
REVOKE ALL ON FUNCTION public.get_widget_pricing(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_widget_pricing(uuid) TO anon, authenticated;

-- ── 6b. get_widget_request_options (101, catalogue from the extras table) ────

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
               'disabled_for', COALESCE(off.vehicles, '[]'::jsonb))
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
        AND  (r.status = 'confirmed' OR (r.status = 'pending' AND r.expires_at > now()))), '[]'::jsonb)
  )
  FROM cs
$$;
REVOKE ALL ON FUNCTION public.get_widget_request_options(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_widget_request_options(uuid) TO anon, authenticated;

-- ── 6c. submit_booking_request (105 + guests and package choices) ────────────
-- New parameters change the signature, so the 105 version is dropped first.
DROP FUNCTION public.submit_booking_request(uuid, uuid, date, date, text, text, text, text, text, jsonb, uuid, numeric, text, uuid, text, text);

CREATE FUNCTION public.submit_booking_request(
  p_company_id        uuid,
  p_vehicle_id        uuid,
  p_pickup_date       date,
  p_return_date       date,
  p_guest_name        text,
  p_guest_email       text,
  p_guest_phone       text  DEFAULT NULL,
  p_message           text  DEFAULT NULL,
  p_locale            text  DEFAULT 'en',
  p_extras            jsonb DEFAULT '{}'::jsonb,
  p_package_id        uuid  DEFAULT NULL,
  p_estimated_total   numeric DEFAULT NULL,
  p_source            text  DEFAULT NULL,
  p_terms_document_id uuid  DEFAULT NULL,
  p_ip                text  DEFAULT NULL,
  p_user_agent        text  DEFAULT NULL,
  p_adults            integer DEFAULT NULL,
  p_children          integer DEFAULT NULL,
  p_package_skip      jsonb DEFAULT '[]'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_settings record;
  v_terms    record;
  v_terms_id uuid;
  v_tz       text;
  v_today    date;
  v_seats    smallint;
  v_email    text := lower(btrim(coalesce(p_guest_email, '')));
  v_name     text := btrim(coalesce(p_guest_name, ''));
  v_phone    text := nullif(btrim(coalesce(p_guest_phone, '')), '');
  v_message  text := nullif(btrim(coalesce(p_message, '')), '');
  v_skip     jsonb := coalesce(p_package_skip, '[]'::jsonb);
  v_id       uuid;
  v_token    uuid;
BEGIN
  SELECT cs.booking_requests_enabled, cs.widget_public_enabled, cs.widget_vehicle_ids,
         cs.company_timezone, cs.booking_currency
    INTO v_settings
    FROM public.company_settings cs
   WHERE cs.id = p_company_id;

  IF NOT FOUND OR NOT v_settings.booking_requests_enabled OR NOT v_settings.widget_public_enabled
     OR NOT public.company_has_addon(p_company_id, 'online_booking') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'disabled');
  END IF;

  SELECT v.seats INTO v_seats
    FROM public.vehicles v
   WHERE v.id = p_vehicle_id AND v.company_id = p_company_id
     AND (v_settings.widget_vehicle_ids IS NULL
          OR cardinality(v_settings.widget_vehicle_ids) = 0
          OR v.id = ANY (v_settings.widget_vehicle_ids));
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'unknown_vehicle');
  END IF;

  -- Input
  v_tz := coalesce(nullif(v_settings.company_timezone, ''), 'UTC');
  BEGIN
    v_today := (now() AT TIME ZONE v_tz)::date;
  EXCEPTION WHEN others THEN
    v_today := (now() AT TIME ZONE 'UTC')::date;
    v_tz := 'UTC';
  END;

  IF p_pickup_date IS NULL OR p_return_date IS NULL
     OR p_return_date <= p_pickup_date
     OR p_pickup_date < v_today
     OR p_return_date - p_pickup_date > 365 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_dates');
  END IF;

  -- Package choices must be a JSON array (checked first: the array functions below fail on anything else).
  IF jsonb_typeof(v_skip) <> 'array' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
  END IF;

  IF char_length(v_name) NOT BETWEEN 1 AND 200
     OR char_length(v_email) > 254 OR v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$'
     OR char_length(coalesce(v_phone, '')) > 50
     OR char_length(coalesce(v_message, '')) > 2000
     OR coalesce(p_locale, '') NOT IN ('en', 'de', 'sk', 'pl', 'cs')
     OR p_extras IS NULL OR jsonb_typeof(p_extras) <> 'object' OR char_length(p_extras::text) > 2000
     OR (p_estimated_total IS NOT NULL AND (p_estimated_total < 0 OR p_estimated_total > 99999999))
     -- Guests (112): adults 1–99, children 0–99 and only with adults.
     OR (p_adults IS NOT NULL AND p_adults NOT BETWEEN 1 AND 99)
     OR (p_children IS NOT NULL AND (p_children NOT BETWEEN 0 AND 99 OR p_adults IS NULL))
     -- Package choices (112): a short list of catalogue ids, only with a package.
     OR jsonb_array_length(v_skip) > 30 OR char_length(v_skip::text) > 2000
     OR (jsonb_array_length(v_skip) > 0 AND p_package_id IS NULL)
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_skip) s WHERE jsonb_typeof(s) <> 'string')
  THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
  END IF;

  IF p_adults IS NOT NULL AND v_seats IS NOT NULL AND p_adults + coalesce(p_children, 0) > v_seats THEN
    RETURN jsonb_build_object('ok', false, 'error', 'too_many_guests');
  END IF;

  IF p_package_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.booking_charges c
     WHERE c.id = p_package_id AND c.company_id = p_company_id AND c.kind = 'package' AND c.active
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
  END IF;

  -- Terms (105): once the company has published terms, the request must accept a current version.
  IF EXISTS (SELECT 1 FROM public.legal_documents d
              WHERE d.company_id = p_company_id AND d.kind = 'terms' AND d.retired_at IS NULL) THEN
    IF p_terms_document_id IS NULL THEN
      RETURN jsonb_build_object('ok', false, 'error', 'terms_required');
    END IF;
    SELECT d.id, d.sha256, d.version, d.locale, d.title, d.storage_path
      INTO v_terms
      FROM public.legal_documents d
     WHERE d.id = p_terms_document_id AND d.company_id = p_company_id
       AND d.kind = 'terms' AND d.retired_at IS NULL;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok', false, 'error', 'terms_outdated');
    END IF;
    v_terms_id := v_terms.id;
  END IF;

  -- One request at a time per vehicle while we check and insert.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_vehicle_id::text, 97));

  -- Stale pending requests stop holding dates.
  UPDATE public.booking_requests
     SET status = 'expired', updated_at = now()
   WHERE vehicle_id = p_vehicle_id AND status = 'pending' AND expires_at <= now();

  -- Spam limits.
  IF (SELECT count(*) FROM public.booking_requests r
       WHERE r.company_id = p_company_id AND r.status = 'pending'
         AND lower(r.guest_email) = v_email) >= 2 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'too_many');
  END IF;
  IF (SELECT count(*) FROM public.booking_requests r
       WHERE r.company_id = p_company_id AND r.created_at > now() - interval '1 hour') >= 20 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'rate_limited');
  END IF;

  -- Dates free? Bookings: pickup day up to (not including) the return day.
  -- Vehicle blocks: every day they touch.
  IF EXISTS (
    SELECT 1 FROM public.bookings b
     WHERE b.company_id = p_company_id AND b.vehicle_id = p_vehicle_id
       AND b.status <> 'cancelled'
       AND daterange((b.pickup_at AT TIME ZONE v_tz)::date,
                     greatest((b.return_at AT TIME ZONE v_tz)::date, (b.pickup_at AT TIME ZONE v_tz)::date + 1), '[)')
           && daterange(p_pickup_date, p_return_date, '[)')
  ) OR EXISTS (
    SELECT 1 FROM public.vehicle_blocks k
     WHERE k.company_id = p_company_id AND k.vehicle_id = p_vehicle_id
       AND daterange((k.start_at AT TIME ZONE v_tz)::date,
                     ((k.end_at - interval '1 microsecond') AT TIME ZONE v_tz)::date + 1, '[)')
           && daterange(p_pickup_date, p_return_date, '[)')
  ) OR EXISTS (
    SELECT 1 FROM public.booking_requests r
     WHERE r.vehicle_id = p_vehicle_id AND r.status IN ('pending', 'confirmed')
       AND daterange(r.pickup_date, r.return_date, '[)') && daterange(p_pickup_date, p_return_date, '[)')
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'dates_taken');
  END IF;

  INSERT INTO public.booking_requests (
    company_id, vehicle_id, pickup_date, return_date, guest_name, guest_email, guest_phone,
    message, locale, extras, package_id, estimated_total, currency, source,
    adults, children, package_skip
  ) VALUES (
    p_company_id, p_vehicle_id, p_pickup_date, p_return_date, v_name, v_email, v_phone,
    v_message, p_locale, p_extras, p_package_id, round(p_estimated_total, 2),
    CASE WHEN p_estimated_total IS NULL THEN NULL ELSE v_settings.booking_currency END,
    left(nullif(btrim(coalesce(p_source, '')), ''), 500),
    p_adults, CASE WHEN p_adults IS NULL THEN NULL ELSE coalesce(p_children, 0) END, v_skip
  )
  RETURNING id, notify_token INTO v_id, v_token;

  IF v_terms_id IS NOT NULL THEN
    INSERT INTO public.terms_acceptances (
      company_id, booking_request_id, legal_document_id, document_sha256,
      guest_email, guest_name, locale, ip, user_agent
    ) VALUES (
      p_company_id, v_id, v_terms.id, v_terms.sha256, v_email, v_name, p_locale,
      left(nullif(btrim(coalesce(p_ip, '')), ''), 100),
      left(nullif(btrim(coalesce(p_user_agent, '')), ''), 500)
    );
    RETURN jsonb_build_object('ok', true, 'id', v_id, 'token', v_token,
      'terms', jsonb_build_object('id', v_terms.id, 'version', v_terms.version, 'locale', v_terms.locale,
                                  'title', v_terms.title, 'storage_path', v_terms.storage_path));
  END IF;

  RETURN jsonb_build_object('ok', true, 'id', v_id, 'token', v_token);
EXCEPTION
  WHEN exclusion_violation THEN
    RETURN jsonb_build_object('ok', false, 'error', 'dates_taken');
END;
$$;
REVOKE ALL ON FUNCTION public.submit_booking_request(uuid, uuid, date, date, text, text, text, text, text, jsonb, uuid, numeric, text, uuid, text, text, integer, integer, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.submit_booking_request(uuid, uuid, date, date, text, text, text, text, text, jsonb, uuid, numeric, text, uuid, text, text, integer, integer, jsonb) TO anon, authenticated;

COMMIT;
