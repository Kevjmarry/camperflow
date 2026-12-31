-- Rollback for 240_job_pay.sql: removes cleaning pay. Everything 240 added is new (no existing
-- function was replaced), so dropping it restores the state after 239.
-- WARNING: deletes every pay rate and every recorded payout, and the counted marks on job claims.

BEGIN;

DROP FUNCTION IF EXISTS public.list_job_pay(date, date, uuid);

DROP TABLE IF EXISTS public.staff_payouts;

DROP TRIGGER IF EXISTS trg_job_pay_count_on_complete ON public.checklist_instances;
DROP FUNCTION IF EXISTS public.job_pay_count_on_complete();

DROP TABLE IF EXISTS public.job_pay_lines;
DROP INDEX IF EXISTS public.idx_job_claims_counted;
ALTER TABLE public.job_claims
  DROP COLUMN IF EXISTS counted_at;

DROP TABLE IF EXISTS public.staff_pay_rates;

DROP FUNCTION IF EXISTS public.job_pay_is_manager(uuid);

COMMIT;
