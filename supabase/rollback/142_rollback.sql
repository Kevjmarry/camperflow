-- Rollback for 142: drops the two client-profile columns (their contents are lost) and the staff
-- read policy on guest_feedback (049 created the table with RLS on and no policies).

BEGIN;

DROP POLICY IF EXISTS guest_feedback_staff_select ON public.guest_feedback;

ALTER TABLE public.customers
  DROP COLUMN IF EXISTS google_review_url,
  DROP COLUMN IF EXISTS staff_notes;

COMMIT;
