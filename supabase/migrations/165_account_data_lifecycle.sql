-- Migration 165: account data lifecycle (Terms: "Data processing agreement", "Ending the service").
--   * companies.cancelled_at: when the subscription ended (set and cleared by the Stripe webhook).
--     Cancelled companies are deleted 90 days later by /api/cron/account-cleanup.
--   * companies.deletion_warning_sent_at: when the "your account will be deleted" e-mail went out
--     to a trial company that never chose a plan (warned 30 days before 12 months after the trial).
--   * company_deletion_log: what the nightly job deleted, warned or would have done in dry-run.
--     Company id, company name, action, reason, date. No personal data. Service role only.
--   * delete_company_data(company_id): deletes every row of one company in one transaction and
--     undoes everything if any row with that company_id is left in any table. Service role only;
--     refuses billing-exempt, demo and paying companies. Storage files and login accounts are
--     removed by the job through the Supabase APIs. Stripe (customer, invoices) is not touched.
-- Staff cannot write the new columns: companies UPDATE is a column list (085) without them.
-- Rollback: supabase/rollback/165_rollback.sql

BEGIN;

-- ── 1. Columns ────────────────────────────────────────────────────────────────
ALTER TABLE public.companies
  ADD COLUMN IF NOT EXISTS cancelled_at             timestamptz,
  ADD COLUMN IF NOT EXISTS deletion_warning_sent_at timestamptz;
COMMENT ON COLUMN public.companies.cancelled_at IS
  'When the subscription was cancelled (Stripe webhook). Data is deleted 90 days later (165).';
COMMENT ON COLUMN public.companies.deletion_warning_sent_at IS
  'When the deletion warning e-mail was sent to a trial company that never chose a plan (165).';

-- ── 2. Deletion log ───────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.company_deletion_log (
  id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id   uuid        NOT NULL,
  company_name text,
  action       text        NOT NULL CHECK (action IN ('delete', 'warn')),
  reason       text        NOT NULL,
  dry_run      boolean     NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS company_deletion_log_created_idx ON public.company_deletion_log (created_at DESC);
ALTER TABLE public.company_deletion_log ENABLE ROW LEVEL SECURITY; -- no policies: service role only
REVOKE ALL ON public.company_deletion_log FROM PUBLIC, anon, authenticated;

-- ── 3. Delete one company's rows ──────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.delete_company_data(p_company_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_c        record;
  v_table    text;
  v_left     boolean;
  v_bookings integer;
  v_vehicles integer;
BEGIN
  SELECT id, name, billing_exempt, subscription_status INTO v_c
    FROM public.companies WHERE id = p_company_id FOR UPDATE;
  IF v_c.id IS NULL THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002'; END IF;
  IF v_c.billing_exempt
     OR p_company_id IN ('aa8c5a35-8c06-4dee-8c13-7b3523f549d2'::uuid, 'e2eb0000-0000-4000-8000-00000000000b'::uuid)
     OR EXISTS (SELECT 1 FROM public.company_settings s WHERE s.id = p_company_id AND s.demo_frozen_date IS NOT NULL)
     OR v_c.subscription_status IN ('active', 'trialing', 'past_due') THEN
    RAISE EXCEPTION 'protected_company' USING ERRCODE = '42501';
  END IF;

  SELECT count(*) INTO v_bookings FROM public.bookings WHERE company_id = p_company_id;
  SELECT count(*) INTO v_vehicles FROM public.vehicles WHERE company_id = p_company_id;

  -- Rows that the company delete would not reach on its own (live check 2026-12-12):
  --   checklist_reopen_history has no link to its checklist; customers and company_settings have
  --   no link to the company; guest_feedback's link blocks the delete instead of following it.
  DELETE FROM public.checklist_reopen_history h
   WHERE h.checklist_instance_id IN (
     SELECT ci.id FROM public.checklist_instances ci
      WHERE ci.company_id = p_company_id
         OR ci.booking_id IN (SELECT b.id FROM public.bookings b WHERE b.company_id = p_company_id)
         OR ci.vehicle_id IN (SELECT v.id FROM public.vehicles v WHERE v.company_id = p_company_id));
  DELETE FROM public.guest_feedback   WHERE company_id = p_company_id;
  DELETE FROM public.customers        WHERE company_id = p_company_id;
  DELETE FROM public.company_settings WHERE id = p_company_id;
  -- Everything else follows the company (ON DELETE CASCADE, directly or through bookings,
  -- vehicles, checklists, extras, contracts, rentals ...).
  DELETE FROM public.companies WHERE id = p_company_id;

  -- Safety net: no table may still hold a row of this company. Any left-over undoes everything.
  FOR v_table IN
    SELECT c.table_name FROM information_schema.columns c
      JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
     WHERE c.table_schema = 'public' AND c.column_name = 'company_id' AND t.table_type = 'BASE TABLE'
       AND c.table_name NOT LIKE 'demo\_backup\_%' AND c.table_name <> 'company_deletion_log'
  LOOP
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM public.%I WHERE company_id = $1)', v_table) INTO v_left USING p_company_id;
    IF v_left THEN RAISE EXCEPTION 'leftover_rows: %', v_table USING ERRCODE = 'P0001'; END IF;
  END LOOP;

  RETURN jsonb_build_object('company_id', p_company_id, 'bookings', v_bookings, 'vehicles', v_vehicles);
END;
$$;
REVOKE ALL ON FUNCTION public.delete_company_data(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_company_data(uuid) TO service_role;

COMMIT;
