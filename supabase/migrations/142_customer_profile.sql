-- 142: client profile (customers page).
--   1. customers.google_review_url: the link to the review the client left (Google does not say who
--      wrote which review, so staff paste it once). https only, max 500 chars.
--   2. customers.staff_notes: internal notes about the client, staff only. Max 2000 chars.
--   3. guest_feedback: staff of the company can read their own guests' feedback (until now only the
--      server wrote it and nobody could read it in the app). Read-only; inserts stay server-side.
-- Existing customers RLS covers the new columns (same row, same company).

BEGIN;

ALTER TABLE public.customers
  ADD COLUMN google_review_url text
    CHECK (google_review_url IS NULL OR (char_length(google_review_url) <= 500 AND google_review_url ~ '^https://')),
  ADD COLUMN staff_notes text
    CHECK (staff_notes IS NULL OR char_length(staff_notes) <= 2000);

CREATE POLICY guest_feedback_staff_select ON public.guest_feedback
  FOR SELECT TO authenticated
  USING (company_id = (SELECT public.current_staff_company_id()));

COMMIT;
