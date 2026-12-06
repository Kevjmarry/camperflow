-- Rollback for migration 119 (extras photos, rules, approvals). Removes what 119 added and puts
-- get_widget_request_options back as it is live now (migration 112). The extra-photos bucket and
-- any uploaded photos are left in place (Supabase doesn't allow deleting storage rows with SQL);
-- only its upload/read/delete rules are removed, so staff can't add more.

BEGIN;

DROP TRIGGER IF EXISTS trg_booking_requests_extras_rules ON public.booking_requests;
DROP FUNCTION IF EXISTS public.booking_requests_extras_rules();
DROP FUNCTION IF EXISTS public.extras_rules_problem(uuid, jsonb, uuid, jsonb);
DROP FUNCTION IF EXISTS public.decide_extra_approval(uuid, uuid, text, text, text);
DROP FUNCTION IF EXISTS public.extra_approval_items(uuid, uuid);
DROP TABLE IF EXISTS public.extra_approvals;

DROP POLICY IF EXISTS "Staff read own company extra photos" ON storage.objects;
DROP POLICY IF EXISTS "Managers upload own company extra photos" ON storage.objects;
DROP POLICY IF EXISTS "Managers delete own company extra photos" ON storage.objects;

DROP TRIGGER IF EXISTS trg_extras_rules_guard ON public.extras;
DROP FUNCTION IF EXISTS public.extras_rules_guard();
ALTER TABLE public.extras
  DROP CONSTRAINT IF EXISTS extras_photo_path_check,
  DROP CONSTRAINT IF EXISTS extras_rules_size_check,
  DROP COLUMN IF EXISTS photo_path,
  DROP COLUMN IF EXISTS requires,
  DROP COLUMN IF EXISTS excludes,
  DROP COLUMN IF EXISTS needs_approval;

-- get_widget_request_options as defined in migration 112 (the live version before 119).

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


COMMIT;
