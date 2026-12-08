-- Rollback for 144: guest_feedback had no DELETE policy before (live: only guest_feedback_staff_select).
BEGIN;
DROP POLICY IF EXISTS guest_feedback_manager_delete ON public.guest_feedback;
COMMIT;
