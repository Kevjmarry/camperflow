-- Migration 114: booked extras per booking, staff editing and price overrides (extras phase 3)
--
-- What it adds:
-- 1. bookings: adults, children (passengers; copied from the request, editable by staff) and
--    package_skip (package parts the guest left out / did not extend, catalogue ids).
-- 2. staff_profiles.can_override_prices: staff allowed to change a booked line's price
--    (managers always can). Only a manager of the same company can change this setting.
-- 3. current_staff_can_override_prices(): manager, or staff with the permission.
-- 4. booking_extras: the booking's priced lines (package, package extensions, extras, fees),
--    a snapshot taken when the line was added: name, quantity, how many the package covers,
--    passengers counted, unit price, VAT rate, calculated amount. Later price-list changes never
--    touch it. A line's price can be overridden (override_amount + reason); only staff allowed
--    to override prices may set, change or remove an override; who and when are stamped by the
--    database. amount = the override if set, else the calculated amount.
-- 5. booking_extras_log: every add, change, removal and price override with old and new values,
--    reason, staff member and time. Written only by a trigger; nobody can edit or delete it.
--
-- Access: staff read and edit their own company's booked lines (RLS + company checks), read the
-- log; anon nothing. No service-role key.
-- Rollback: supabase/rollback/114_rollback.sql

BEGIN;

-- ── 1. Passengers and package choices on bookings ────────────────────────────

ALTER TABLE public.bookings
  ADD COLUMN adults       smallint CHECK (adults IS NULL OR adults BETWEEN 1 AND 99),
  ADD COLUMN children     smallint CHECK (children IS NULL OR children BETWEEN 0 AND 99),
  ADD COLUMN package_skip jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(package_skip) = 'array');

-- ── 2. Price override permission ─────────────────────────────────────────────

ALTER TABLE public.staff_profiles
  ADD COLUMN can_override_prices boolean NOT NULL DEFAULT false;

CREATE FUNCTION public.staff_profiles_price_permission_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  -- Signed-in users: only a manager of the same company may grant or remove the permission.
  -- (No signed-in user = the database owner, e.g. the SQL editor or migrations.)
  IF auth.uid() IS NOT NULL
     AND ((TG_OP = 'INSERT' AND NEW.can_override_prices)
          OR (TG_OP = 'UPDATE' AND NEW.can_override_prices IS DISTINCT FROM OLD.can_override_prices))
     AND NOT (public.current_staff_can_manage() AND NEW.company_id = public.current_staff_company_id()) THEN
    RAISE EXCEPTION 'Only a manager can change the price override permission' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.staff_profiles_price_permission_guard() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER staff_profiles_price_permission_guard
  BEFORE INSERT OR UPDATE ON public.staff_profiles
  FOR EACH ROW EXECUTE FUNCTION public.staff_profiles_price_permission_guard();

-- ── 3. Who may override prices ───────────────────────────────────────────────

CREATE FUNCTION public.current_staff_can_override_prices()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.staff_profiles
     WHERE auth_user_id = auth.uid()
       AND (role = 'admin' OR can_manage = true OR can_override_prices = true)
  )
$$;
REVOKE ALL ON FUNCTION public.current_staff_can_override_prices() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.current_staff_can_override_prices() TO authenticated;

-- ── 4. Booked lines ──────────────────────────────────────────────────────────

CREATE TABLE public.booking_extras (
  id                uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id        uuid          NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  booking_id        uuid          NOT NULL REFERENCES public.bookings(id) ON DELETE CASCADE,
  kind              text          NOT NULL CHECK (kind IN ('package', 'extension', 'extra', 'fee')),
  charge_id         uuid          REFERENCES public.booking_charges(id) ON DELETE SET NULL,
  catalog_extra_id  text          CHECK (catalog_extra_id IS NULL OR char_length(catalog_extra_id) <= 100),
  name_i18n         jsonb         CHECK (name_i18n IS NULL OR jsonb_typeof(name_i18n) = 'object'),
  quantity          integer       NOT NULL DEFAULT 1 CHECK (quantity BETWEEN 0 AND 9999),
  included_quantity integer       NOT NULL DEFAULT 0 CHECK (included_quantity BETWEEN 0 AND 9999),
  extra_units       integer       CHECK (extra_units IS NULL OR extra_units BETWEEN 0 AND 9999),
  persons           smallint      CHECK (persons IS NULL OR persons BETWEEN 1 AND 198),
  calc              text          CHECK (calc IS NULL OR calc IN ('per_booking', 'per_unit', 'percent', 'free')),
  unit_amount       numeric(10,2) CHECK (unit_amount IS NULL OR unit_amount >= 0),
  vat_rate          numeric(5,2)  CHECK (vat_rate IS NULL OR (vat_rate >= 0 AND vat_rate <= 100)),
  calculated_amount numeric(10,2) NOT NULL CHECK (calculated_amount >= 0),
  override_amount   numeric(10,2) CHECK (override_amount IS NULL OR override_amount >= 0),
  override_reason   text          CHECK (override_reason IS NULL OR char_length(override_reason) BETWEEN 5 AND 500),
  override_by       uuid          REFERENCES public.staff_profiles(profile_id) ON DELETE SET NULL,
  override_at       timestamptz,
  amount            numeric(10,2) GENERATED ALWAYS AS (coalesce(override_amount, calculated_amount)) STORED,
  sort_order        integer       NOT NULL DEFAULT 0,
  created_at        timestamptz   NOT NULL DEFAULT now(),
  created_by        uuid          REFERENCES public.staff_profiles(profile_id) ON DELETE SET NULL,
  updated_at        timestamptz   NOT NULL DEFAULT now(),
  CHECK ((override_amount IS NULL) = (override_reason IS NULL))
);
CREATE INDEX booking_extras_booking ON public.booking_extras (booking_id);
CREATE INDEX booking_extras_company ON public.booking_extras (company_id);

-- Override guard: only staff allowed to override prices touch the override; stamps who/when.
CREATE FUNCTION public.booking_extras_override_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_changed boolean;
BEGIN
  NEW.override_reason := nullif(btrim(coalesce(NEW.override_reason, '')), '');
  v_changed := CASE WHEN TG_OP = 'INSERT' THEN NEW.override_amount IS NOT NULL OR NEW.override_reason IS NOT NULL
                    ELSE NEW.override_amount IS DISTINCT FROM OLD.override_amount
                         OR NEW.override_reason IS DISTINCT FROM OLD.override_reason END;
  IF v_changed THEN
    IF NOT public.current_staff_can_override_prices()
       OR NEW.company_id IS DISTINCT FROM public.current_staff_company_id() THEN
      RAISE EXCEPTION 'You are not allowed to override prices' USING ERRCODE = '42501';
    END IF;
    IF NEW.override_amount IS NOT NULL AND char_length(coalesce(NEW.override_reason, '')) < 5 THEN
      RAISE EXCEPTION 'A price override needs a reason of at least 5 characters' USING ERRCODE = '23514';
    END IF;
    IF NEW.override_amount IS NULL THEN
      NEW.override_reason := NULL; NEW.override_by := NULL; NEW.override_at := NULL;
    ELSE
      NEW.override_by := (SELECT sp.profile_id FROM public.staff_profiles sp
                           WHERE sp.auth_user_id = auth.uid() AND sp.company_id = NEW.company_id LIMIT 1);
      NEW.override_at := now();
    END IF;
  ELSIF TG_OP = 'UPDATE' THEN
    NEW.override_by := OLD.override_by;
    NEW.override_at := OLD.override_at;
  ELSE
    NEW.override_by := NULL; NEW.override_at := NULL;
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.created_by := (SELECT sp.profile_id FROM public.staff_profiles sp
                        WHERE sp.auth_user_id = auth.uid() AND sp.company_id = NEW.company_id LIMIT 1);
  ELSE
    NEW.created_by := OLD.created_by;
    NEW.updated_at := now();
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.booking_extras_override_guard() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER booking_extras_override_guard
  BEFORE INSERT OR UPDATE ON public.booking_extras
  FOR EACH ROW EXECUTE FUNCTION public.booking_extras_override_guard();

ALTER TABLE public.booking_extras ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.booking_extras FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.booking_extras TO authenticated;

CREATE POLICY booking_extras_staff_select ON public.booking_extras
  FOR SELECT TO authenticated
  USING (company_id = public.current_staff_company_id());
CREATE POLICY booking_extras_staff_insert ON public.booking_extras
  FOR INSERT TO authenticated
  WITH CHECK (
    company_id = public.current_staff_company_id()
    AND EXISTS (SELECT 1 FROM public.bookings b WHERE b.id = booking_id AND b.company_id = booking_extras.company_id));
CREATE POLICY booking_extras_staff_update ON public.booking_extras
  FOR UPDATE TO authenticated
  USING (company_id = public.current_staff_company_id())
  WITH CHECK (
    company_id = public.current_staff_company_id()
    AND EXISTS (SELECT 1 FROM public.bookings b WHERE b.id = booking_id AND b.company_id = booking_extras.company_id));
CREATE POLICY booking_extras_staff_delete ON public.booking_extras
  FOR DELETE TO authenticated
  USING (company_id = public.current_staff_company_id());

-- ── 5. Change log (append-only) ──────────────────────────────────────────────

CREATE TABLE public.booking_extras_log (
  id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id       uuid        NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  booking_id       uuid        NOT NULL REFERENCES public.bookings(id) ON DELETE CASCADE,
  line_id          uuid,        -- no FK: the log outlives a removed line
  action           text        NOT NULL CHECK (action IN ('add', 'change', 'remove', 'override', 'override_removed')),
  kind             text,
  charge_id        uuid,
  catalog_extra_id text,
  name_i18n        jsonb,
  old_values       jsonb,
  new_values       jsonb,
  reason           text,
  staff_id         uuid        REFERENCES public.staff_profiles(profile_id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX booking_extras_log_booking ON public.booking_extras_log (booking_id, created_at);
CREATE INDEX booking_extras_log_company ON public.booking_extras_log (company_id);

ALTER TABLE public.booking_extras_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.booking_extras_log FROM anon, authenticated;
GRANT SELECT ON public.booking_extras_log TO authenticated;
CREATE POLICY booking_extras_log_staff_select ON public.booking_extras_log
  FOR SELECT TO authenticated
  USING (company_id = public.current_staff_company_id());

CREATE FUNCTION public.booking_extras_write_log()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row    public.booking_extras;
  v_staff  uuid;
  v_vals   text[] := ARRAY['quantity', 'included_quantity', 'extra_units', 'persons', 'unit_amount', 'calculated_amount', 'override_amount'];
  v_old    jsonb;
  v_new    jsonb;
BEGIN
  v_row := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  -- A booking deleted with its lines: nothing to log (the log rows go with the booking).
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM public.bookings b WHERE b.id = OLD.booking_id) THEN
    RETURN NULL;
  END IF;
  SELECT sp.profile_id INTO v_staff FROM public.staff_profiles sp
   WHERE sp.auth_user_id = auth.uid() AND sp.company_id = v_row.company_id LIMIT 1;
  IF TG_OP <> 'INSERT' THEN
    SELECT jsonb_object_agg(k, to_jsonb(OLD) -> k) INTO v_old FROM unnest(v_vals) k;
  END IF;
  IF TG_OP <> 'DELETE' THEN
    SELECT jsonb_object_agg(k, to_jsonb(NEW) -> k) INTO v_new FROM unnest(v_vals) k;
  END IF;

  IF TG_OP = 'UPDATE' AND NEW.override_amount IS DISTINCT FROM OLD.override_amount THEN
    INSERT INTO public.booking_extras_log (company_id, booking_id, line_id, action, kind, charge_id, catalog_extra_id,
                                           name_i18n, old_values, new_values, reason, staff_id)
    VALUES (NEW.company_id, NEW.booking_id, NEW.id,
            CASE WHEN NEW.override_amount IS NULL THEN 'override_removed' ELSE 'override' END,
            NEW.kind, NEW.charge_id, NEW.catalog_extra_id, NEW.name_i18n, v_old, v_new,
            coalesce(NEW.override_reason, OLD.override_reason), v_staff);
  END IF;
  IF TG_OP = 'UPDATE' AND (v_old - 'override_amount') IS NOT DISTINCT FROM (v_new - 'override_amount') THEN
    RETURN NULL;  -- nothing else changed
  END IF;
  INSERT INTO public.booking_extras_log (company_id, booking_id, line_id, action, kind, charge_id, catalog_extra_id,
                                         name_i18n, old_values, new_values, reason, staff_id)
  VALUES (v_row.company_id, v_row.booking_id, v_row.id,
          CASE TG_OP WHEN 'INSERT' THEN 'add' WHEN 'DELETE' THEN 'remove' ELSE 'change' END,
          v_row.kind, v_row.charge_id, v_row.catalog_extra_id, v_row.name_i18n,
          CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE v_old - 'override_amount' END,
          CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE v_new - 'override_amount' END,
          CASE WHEN TG_OP = 'INSERT' THEN NEW.override_reason ELSE NULL END, v_staff);
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.booking_extras_write_log() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER booking_extras_write_log
  AFTER INSERT OR UPDATE OR DELETE ON public.booking_extras
  FOR EACH ROW EXECUTE FUNCTION public.booking_extras_write_log();

COMMIT;
