-- Rollback for 145 (customers had none of these before 145).
BEGIN;
DROP TRIGGER IF EXISTS trg_customers_flag_managers_only ON public.customers;
DROP FUNCTION IF EXISTS public.customers_flag_managers_only();
ALTER TABLE public.customers DROP COLUMN IF EXISTS do_not_contact_reason, DROP COLUMN IF EXISTS do_not_contact_at;
COMMIT;
