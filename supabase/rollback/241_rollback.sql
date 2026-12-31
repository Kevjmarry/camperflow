-- Rollback 241: the live definition before 241 (read from the database 2026-12-31).
BEGIN;

CREATE OR REPLACE FUNCTION public.trg_cleanup_checklists_on_unconfirm()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'extensions'
AS $function$
begin
  if new.status in ('draft', 'cancelled')
     and old.status not in ('draft', 'cancelled') then

    delete from public.checklist_instances
    where booking_id = new.id;

    if new.vehicle_id is not null then
      perform public.recompute_vehicle_readiness(new.vehicle_id);
    end if;

  end if;

  return new;
end;
$function$;

COMMIT;
