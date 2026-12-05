-- Rollback for migration 123 (guest reports, out-of-hours return, lost and found).
-- 123 only adds objects, so this removes them. The private bucket guest-report-photos stays (with
-- its policies gone, only the dashboard can reach it): Supabase doesn't allow deleting files with
-- SQL. To remove it: Storage → guest-report-photos → empty, then delete the bucket.

BEGIN;

DROP FUNCTION IF EXISTS public.staff_handle_guest_report(uuid, text, text);
DROP FUNCTION IF EXISTS public.guest_submit_report(text, uuid, text, jsonb, text[]);
DROP FUNCTION IF EXISTS public.guest_photo_ticket(text, uuid, text, int);
DROP FUNCTION IF EXISTS public.get_guest_reports(text, uuid);
DROP FUNCTION IF EXISTS public.guest_report_window_open(text, text, timestamptz, timestamptz, text);

DROP POLICY IF EXISTS "Guests upload ticketed report photos" ON storage.objects;
DROP POLICY IF EXISTS "Staff read own company guest report photos" ON storage.objects;
DROP FUNCTION IF EXISTS public.guest_photo_upload_allowed(text);

ALTER TABLE public.company_settings
  DROP COLUMN IF EXISTS guest_self_return_instructions,
  DROP COLUMN IF EXISTS guest_self_return_enabled;

DROP TABLE IF EXISTS public.guest_photo_tickets;
DROP TABLE IF EXISTS public.guest_reports;

COMMIT;
