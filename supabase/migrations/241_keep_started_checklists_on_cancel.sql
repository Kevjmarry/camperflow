-- 241: Cancelling a booking keeps its started checklists (Kevin 2026-12-31, found by the 238 D1 test).
--
-- trg_cleanup_checklists_on_unconfirm (live only, never in a migration before) deleted EVERY checklist
-- of a booking set to draft or cancelled: started and completed ones too, with their ticks, notes and
-- photos. A mistaken cancel then un-cancel lost the record. Now only untouched checklists go: still
-- pending, never started or completed, no item ticked, noted or flagged. Started ones stay (238 already
-- refuses to complete a handover/return on a cancelled booking and hides them from Vehicle condition);
-- an un-cancel re-provisions the missing ones (077, ON CONFLICT DO NOTHING keeps the kept ones).
-- Same signature, same trigger; vehicle readiness is still recomputed.

BEGIN;

CREATE OR REPLACE FUNCTION public.trg_cleanup_checklists_on_unconfirm()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'extensions'
AS $function$
begin
  if new.status in ('draft', 'cancelled')
     and old.status not in ('draft', 'cancelled') then

    -- [241] only checklists nobody has touched
    delete from public.checklist_instances ci
    where ci.booking_id = new.id
      and ci.company_id = new.company_id
      and ci.status = 'pending'
      and ci.started_at is null
      and ci.completed_at is null
      and not exists (
        select 1 from public.checklist_instance_items it
        where it.instance_id = ci.id
          and (it.checked or it.notes is not null or coalesce(it.issue_flag, false))
      );

    if new.vehicle_id is not null then
      perform public.recompute_vehicle_readiness(new.vehicle_id);
    end if;

  end if;

  return new;
end;
$function$;

COMMIT;
