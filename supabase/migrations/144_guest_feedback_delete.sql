-- 144: managers (admin or can_manage) can delete their own company's guest feedback, from the
-- client profile. Staff keep read-only access (142); inserts stay server-side (guest route).

BEGIN;

CREATE POLICY guest_feedback_manager_delete ON public.guest_feedback
  FOR DELETE TO authenticated
  USING (company_id = (SELECT public.current_staff_company_id())
         AND (SELECT public.current_staff_can_manage()));

COMMIT;
