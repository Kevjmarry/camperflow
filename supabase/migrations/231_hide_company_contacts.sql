-- 231: company address and phones no longer public (full-app audit, Kevin 2026-12-27, item 13).
-- Apply AFTER the app version that reads them through get_guest_company_contacts (migration 230)
-- is live: guest pages (emergency, trip pack, pickup / return texts) then get them with the
-- booking's secret token; anon can no longer list every company's address and phones.
-- Company names and logos stay readable (guest pages and the widget need them).
-- Rollback: supabase/rollback/231_rollback.sql
--
-- PRE-CHECK: get_guest_company_contacts exists (expect 1)
--   SELECT count(*) FROM pg_proc WHERE proname = 'get_guest_company_contacts';
-- POST-CHECK: all false
--   SELECT c, has_column_privilege('anon', 'public.companies', c, 'SELECT') FROM unnest(ARRAY['address', 'contact_phone',
--     'emergency_accident_phone_primary', 'emergency_accident_phone_secondary', 'emergency_breakdown_phone_primary',
--     'emergency_breakdown_phone_secondary']) AS c;

REVOKE SELECT (address, contact_phone,
               emergency_accident_phone_primary, emergency_accident_phone_secondary,
               emergency_breakdown_phone_primary, emergency_breakdown_phone_secondary)
  ON public.companies FROM anon;
