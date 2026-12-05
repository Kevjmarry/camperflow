-- Rollback of migration 129 (ID photo retention). Both columns are new in 129; dropping them
-- loses each company's retention setting and the "ID photos deleted on" dates (photos already
-- deleted stay deleted).

BEGIN;

DROP INDEX IF EXISTS public.idx_bookings_id_photos_pending;
ALTER TABLE public.bookings DROP COLUMN IF EXISTS id_photos_deleted_at;
ALTER TABLE public.company_settings DROP COLUMN IF EXISTS id_photo_retention_days;

COMMIT;
