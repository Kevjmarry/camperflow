-- Rollback of 243 (managers decide who is on a job): drops manage_job_claim and takes the [243]
-- one-trainee check out of claim_job (back to its 242 definition, live before 243). Claims and pay
-- lines a manager made stay as they are.

BEGIN;

DROP FUNCTION IF EXISTS public.manage_job_claim(uuid, text, uuid, uuid);

DO $patch$
DECLARE
  fn     oid;
  def    text;
  n      integer;
  added  text := $r$IF v_trainee AND EXISTS (SELECT 1 FROM public.job_claims WHERE checklist_instance_id = v_inst.id AND status = 'active' AND is_trainee) THEN /* [243] one trainee per job */
    RETURN jsonb_build_object('error', 'trainee_full');
  END IF;
  IF v_trainee THEN$r$;
BEGIN
  SELECT CASE WHEN count(*) = 1 THEN min(p.oid) END INTO fn
    FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
   WHERE ns.nspname = 'public' AND p.proname = 'claim_job';
  IF fn IS NULL THEN
    RAISE EXCEPTION 'rollback 243: expected exactly one public.claim_job function';
  END IF;
  def := pg_get_functiondef(fn);
  n := (length(def) - length(replace(def, added, ''))) / length(added);
  IF n = 1 THEN
    EXECUTE replace(def, added, 'IF v_trainee THEN');
  ELSIF position('[243]' IN def) > 0 THEN
    RAISE EXCEPTION 'rollback 243: claim_job has a changed [243] check; fix it by hand';
  END IF;
END
$patch$;

COMMIT;
