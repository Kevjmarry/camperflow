-- Rollback 177: staff availability. Removes the functions, the table (and its rows), the push type
-- (its company settings, queued pushes and mutes cascade or are cleared) and the company switch.

BEGIN;

DROP FUNCTION IF EXISTS public.decide_time_off(uuid, boolean, text);
DROP FUNCTION IF EXISTS public.cancel_time_off(uuid);
DROP FUNCTION IF EXISTS public.request_time_off(date, date, text, time, time, text);

DROP TABLE IF EXISTS public.staff_unavailability;

UPDATE public.staff_notification_prefs SET muted_types = array_remove(muted_types, 'staff_time_off')
 WHERE 'staff_time_off' = ANY (muted_types);
DELETE FROM public.push_outbox WHERE notification_type = 'staff_time_off';
DELETE FROM public.notification_types WHERE key = 'staff_time_off';

ALTER TABLE public.company_settings DROP COLUMN IF EXISTS staff_time_off_approval;

COMMIT;
