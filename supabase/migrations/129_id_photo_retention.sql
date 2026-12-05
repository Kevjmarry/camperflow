-- Migration 129: automatic deletion of ID document photos (digital booking flow, Phase 3 D1)
--
-- ID document photos (checklist group 'id', private bucket checklist-id-documents since 104) are
-- deleted a number of days after the trip ends. Contracts, signed PDFs, terms acceptances and the
-- renter details on the contract are kept (needed legally); only the photos go.
--
-- 1. company_settings.id_photo_retention_days: days after the return (1–365, default 30).
--    Managers change it on the Company page. Not readable by anon (091 grants anon named
--    columns only).
-- 2. bookings.id_photos_deleted_at: set by the nightly job (/api/cron/purge-id-photos, Vercel
--    cron) once the booking's ID photos are deleted; staff see the date on the booking.
--
-- The job runs with the service-role key (approved by Kevin 2026-12-05, for deleting ID photos
-- only): Supabase deletes storage files only through the storage API.
-- Rollback: supabase/rollback/129_rollback.sql

BEGIN;

ALTER TABLE public.company_settings
  ADD COLUMN id_photo_retention_days smallint NOT NULL DEFAULT 30
    CONSTRAINT company_settings_id_photo_retention_days_check CHECK (id_photo_retention_days BETWEEN 1 AND 365);

ALTER TABLE public.bookings
  ADD COLUMN id_photos_deleted_at timestamptz;

-- The nightly job finds finished trips whose photos are still there.
CREATE INDEX idx_bookings_id_photos_pending
  ON public.bookings (return_at)
  WHERE id_photos_deleted_at IS NULL AND status IN ('completed', 'cancelled');

COMMIT;
