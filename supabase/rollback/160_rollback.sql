-- Rollback for migration 160 (trial, access state, limits). Restores the live definitions of
-- seed_new_company_addons (111) and run_push_notifications (152); drops what 160 added.
-- Queued plan_trial pushes are removed with their type.

BEGIN;

DROP TRIGGER IF EXISTS bookings_plan_limits ON public.bookings;
DROP TRIGGER IF EXISTS vehicles_plan_limits ON public.vehicles;
DROP TRIGGER IF EXISTS staff_profiles_plan_limits ON public.staff_profiles;
DROP FUNCTION IF EXISTS public.enforce_plan_limits();

CREATE OR REPLACE FUNCTION public.run_push_notifications()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.queue_missed_handover_pushes(NULL);
  PERFORM public.queue_booking_reminder_pushes(NULL);
  PERFORM public.queue_compliance_pushes(NULL);
  PERFORM public.queue_guest_reminder_pushes(NULL);
  PERFORM public.queue_contract_balance_pushes(NULL);

  DELETE FROM public.push_outbox WHERE created_at < now() - interval '30 days';
  DELETE FROM public.guest_push_outbox WHERE created_at < now() - interval '30 days';
  DELETE FROM public.guest_push_subscriptions s
  USING public.bookings b
  WHERE b.id = s.booking_id
    AND (b.status = 'cancelled' OR b.return_at < now() - interval '7 days');

  IF EXISTS (SELECT 1 FROM public.push_outbox
              WHERE status IN ('queued','sending') AND not_before <= now())
     OR EXISTS (SELECT 1 FROM public.guest_push_outbox
              WHERE status IN ('queued','sending') AND not_before <= now()) THEN
    PERFORM public.push_wake_delivery();
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.run_push_notifications() FROM PUBLIC, anon, authenticated;

DROP FUNCTION IF EXISTS public.queue_plan_trial_pushes(uuid);
DELETE FROM public.push_outbox WHERE notification_type = 'plan_trial';
DELETE FROM public.company_notification_settings WHERE notification_type = 'plan_trial';
DELETE FROM public.notification_types WHERE key = 'plan_trial';

DROP FUNCTION IF EXISTS public.my_billing_status();
DROP FUNCTION IF EXISTS public.company_billing_state(uuid);
DROP FUNCTION IF EXISTS public.billing_state_for(text, timestamptz, boolean, timestamptz);

CREATE OR REPLACE FUNCTION public.seed_new_company_addons()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.company_addons (company_id, addon_key, enabled, included_in_plan, activated_at, trial_ends_at)
  VALUES
    (NEW.id, 'availability_widget', true, true,  now(), NULL),
    (NEW.id, 'review_funnel',       true, true,  now(), NULL),
    (NEW.id, 'online_booking',      true, false, now(), now() + interval '14 days'),
    (NEW.id, 'digital_contracts',   true, false, now(), now() + interval '14 days')
  ON CONFLICT (company_id, addon_key) DO NOTHING;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.seed_new_company_addons() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS companies_set_trial ON public.companies;
DROP FUNCTION IF EXISTS public.set_new_company_trial();

ALTER TABLE public.companies
  DROP COLUMN IF EXISTS trial_ends_at,
  DROP COLUMN IF EXISTS billing_exempt;

COMMIT;
