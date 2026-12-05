-- Migration 128: copy extras added to the old JSON list after migration 112 into the extras table.
--
-- Migration 112 copied every company's company_settings.extras_catalog JSON items into
-- public.extras once, and keeps the JSON in step with the table (table → JSON only). Until the
-- extras PR is live, the old Company Settings screen still writes the JSON list, so items added
-- there since 112 are missing from the table (and would vanish from the new Pricing page).
-- This repeats 112's copy for the missing items only: same ids (so their prices and contract
-- codes stay linked), same rules, nothing existing is changed. Safe to run more than once.
--
-- Rollback: supabase/rollback/128_rollback.sql

BEGIN;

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

COMMIT;
