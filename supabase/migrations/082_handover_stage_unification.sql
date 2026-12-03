-- Migration 082: handover-stage unification (DB side)
--
-- 'handover' and 'pickup' are the same handover stage. No data is converted; every
-- handover-only check now accepts both types (the app mirrors this with
-- lib/checklists/handoverStage.ts).
--
-- Source: live definitions exported 2026-12-03 (live-definitions.csv, not committed).
-- Each object below is that live text with ONLY the handover-stage checks changed.
-- Rollback: supabase/rollback/082_rollback.sql (restores the live text).
--
-- Already accept both types, unchanged: prevent_return_before_handover,
-- prevent_return_item_updates_before_handover.
-- Not changed: generate_booking_checklists / ensure_booking_checklists (they map the
-- 'pickup' template type to the stage already), get_guest_checklists_by_code (scope-based),
-- enforce_checklist_instance_completion_lock (type-agnostic).

BEGIN;

-- 1. ops_bookings view: handover_checklist_done / handover_items_* and the on_rent
--    state now count 'pickup' instances (was 'handover' only).
-- CREATE OR REPLACE VIEW resets view options (e.g. security_invoker). Save the live
-- options first and re-apply them afterwards, so the view's security settings never change.
CREATE TEMP TABLE _ops_bookings_opts ON COMMIT DROP AS
  SELECT reloptions FROM pg_class WHERE oid = 'public.ops_bookings'::regclass;

CREATE OR REPLACE VIEW public.ops_bookings AS
 SELECT b.id,
    b.company_id,
    b.booking_number,
    b.status AS booking_status,
    b.pickup_at,
    b.return_at,
    b.customer_name,
    b.customer_phone,
    b.customer_email,
    b.notes,
    v.id AS vehicle_id,
    v.name AS vehicle_name,
    v.status AS vehicle_status,
    v.operational_hold,
        CASE
            WHEN b.status = 'cancelled'::booking_status THEN 'cancelled'::text
            WHEN b.status = 'completed'::booking_status OR COALESCE(r.checklist_done, false) THEN 'completed'::text
            WHEN b.status = 'on_rent'::booking_status OR COALESCE(h.checklist_done, false) THEN 'on_rent'::text
            ELSE b.status::text
        END AS operational_status,
        CASE
            WHEN b.status = 'cancelled'::booking_status THEN 'cancelled'::text
            WHEN b.status = 'completed'::booking_status OR COALESCE(r.checklist_done, false) THEN 'completed'::text
            WHEN (b.status = 'on_rent'::booking_status OR COALESCE(h.checklist_done, false)) AND get_company_now(b.company_id) >= b.return_at THEN 'start_return'::text
            WHEN b.status = 'on_rent'::booking_status OR COALESCE(h.checklist_done, false) THEN 'await_return'::text
            WHEN get_company_now(b.company_id) >= b.pickup_at AND get_company_now(b.company_id) < b.return_at THEN 'start_handover'::text
            WHEN get_company_now(b.company_id) < b.pickup_at THEN 'prepare_for_pickup'::text
            ELSE 'check_booking'::text
        END AS next_action,
    EXTRACT(epoch FROM b.pickup_at - get_company_now(b.company_id)) / 3600::numeric AS hours_to_pickup,
        CASE
            WHEN date(b.pickup_at) = date(get_company_now(b.company_id)) AND (b.status <> ALL (ARRAY['on_rent'::booking_status, 'completed'::booking_status, 'cancelled'::booking_status])) AND NOT COALESCE(h.checklist_done, false) THEN 'pickup_today'::text
            WHEN date(b.return_at) = date(get_company_now(b.company_id)) AND (b.status <> ALL (ARRAY['completed'::booking_status, 'cancelled'::booking_status])) AND NOT COALESCE(r.checklist_done, false) THEN 'return_today'::text
            WHEN get_company_now(b.company_id) > b.return_at AND b.status <> 'completed'::booking_status AND NOT COALESCE(r.checklist_done, false) THEN 'overdue_return'::text
            ELSE NULL::text
        END AS ops_flag,
        CASE
            WHEN get_company_now(b.company_id) > b.return_at AND b.status <> 'completed'::booking_status AND NOT COALESCE(r.checklist_done, false) THEN true
            ELSE false
        END AS is_overdue,
        CASE
            WHEN get_company_now(b.company_id) > b.return_at AND b.status <> 'completed'::booking_status THEN 1
            WHEN date(b.return_at) = date(get_company_now(b.company_id)) THEN 2
            WHEN date(b.pickup_at) = date(get_company_now(b.company_id)) THEN 3
            WHEN b.pickup_at > get_company_now(b.company_id) THEN 4
            ELSE 5
        END AS ops_priority,
        CASE
            WHEN v.operational_hold = true THEN true
            ELSE false
        END AS vehicle_blocked,
    COALESCE(h.total_items, 0::bigint) AS handover_items_total,
    COALESCE(h.completed_items, 0::bigint) AS handover_items_done,
    COALESCE(h.checklist_done, false) AS handover_checklist_done,
    COALESCE(r.total_items, 0::bigint) AS return_items_total,
    COALESCE(r.completed_items, 0::bigint) AS return_items_done,
    COALESCE(r.checklist_done, false) AS return_checklist_done,
    COALESCE(c.total_items, 0::bigint) AS cleaning_items_total,
    COALESCE(c.completed_items, 0::bigint) AS cleaning_items_done
   FROM bookings b
     LEFT JOIN vehicles v ON v.id = b.vehicle_id
     LEFT JOIN ( SELECT ci.booking_id,
            count(items.id) AS total_items,
            count(*) FILTER (WHERE items.checked = true) AS completed_items,
            bool_or(ci.status = 'completed'::text) AS checklist_done
           FROM checklist_instances ci
             LEFT JOIN checklist_instance_items items ON items.instance_id = ci.id
          WHERE ci.checklist_type IN ('handover'::text, 'pickup'::text)
          GROUP BY ci.booking_id) h ON h.booking_id = b.id
     LEFT JOIN ( SELECT ci.booking_id,
            count(items.id) AS total_items,
            count(*) FILTER (WHERE items.checked = true) AS completed_items,
            bool_or(ci.status = 'completed'::text) AS checklist_done
           FROM checklist_instances ci
             LEFT JOIN checklist_instance_items items ON items.instance_id = ci.id
          WHERE ci.checklist_type = 'return'::text
          GROUP BY ci.booking_id) r ON r.booking_id = b.id
     LEFT JOIN ( SELECT ci.booking_id,
            count(items.id) AS total_items,
            count(*) FILTER (WHERE items.checked = true) AS completed_items
           FROM checklist_instances ci
             LEFT JOIN checklist_instance_items items ON items.instance_id = ci.id
          WHERE ci.checklist_type = 'cleaning'::text
          GROUP BY ci.booking_id) c ON c.booking_id = b.id;

DO $$
DECLARE opts text[];
BEGIN
  SELECT reloptions INTO opts FROM _ops_bookings_opts;
  IF opts IS NOT NULL THEN
    EXECUTE format('ALTER VIEW public.ops_bookings SET (%s)', array_to_string(opts, ', '));
  END IF;
END $$;

-- 2. recompute_checklist_instance_status: 'pickup' gets the handover branch (needs
--    office + handover confirmations) instead of auto-completing when all items are ticked. (D2)
CREATE OR REPLACE FUNCTION public.recompute_checklist_instance_status(p_instance_id uuid, p_checked_by uuid DEFAULT NULL::uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_total int;
  v_checked int;
  v_checklist_type text;
  v_office_ok boolean;
  v_handover_ok boolean;
begin
  select
    ci.checklist_type,
    coalesce(ci.office_deposit_collected, false)
      and coalesce(ci.office_id_verified, false)
      and coalesce(ci.office_contract_signed, false),
    coalesce(ci.handover_keys_given, false)
      and coalesce(ci.handover_documents_given, false)
  into
    v_checklist_type,
    v_office_ok,
    v_handover_ok
  from public.checklist_instances ci
  where ci.id = p_instance_id;

  select count(*) into v_total
  from public.checklist_instance_items
  where instance_id = p_instance_id;

  select count(*) into v_checked
  from public.checklist_instance_items
  where instance_id = p_instance_id
    and checked = true;

  -- HANDOVER STAGE: 'handover' and 'pickup' are the same stage (migration 082).
  -- 'pickup' previously fell through to OTHER and auto-completed when every item was ticked.
  if v_checklist_type in ('handover', 'pickup') then

    if v_total > 0 and v_checked = v_total and v_office_ok and v_handover_ok then
      update public.checklist_instances
      set status = 'completed',
          started_at = coalesce(started_at, now()),
          completed_at = coalesce(completed_at, now()),
          completed_by = coalesce(p_checked_by, completed_by)
      where id = p_instance_id;

    elsif v_checked = 0
      and not v_office_ok
      and not v_handover_ok then

      update public.checklist_instances
      set status = 'pending',
          completed_at = null,
          completed_by = null
      where id = p_instance_id;

    else
      update public.checklist_instances
      set status = 'in_progress',
          started_at = coalesce(started_at, now()),
          completed_at = null,
          completed_by = null
      where id = p_instance_id;

    end if;

  -- RETURN (NEW FIX)
  elsif v_checklist_type = 'return' then

    if v_checked = 0 then
      update public.checklist_instances
      set status = 'pending',
          completed_at = null,
          completed_by = null
      where id = p_instance_id;

    else
      update public.checklist_instances
      set status = 'in_progress',
          started_at = coalesce(started_at, now()),
          completed_at = null,
          completed_by = null
      where id = p_instance_id;

    end if;

  -- OTHER CHECKLISTS (unchanged)
  else

    if v_total > 0 and v_checked = v_total then
      update public.checklist_instances
      set status = 'completed',
          started_at = coalesce(started_at, now()),
          completed_at = coalesce(completed_at, now()),
          completed_by = coalesce(p_checked_by, completed_by)
      where id = p_instance_id;

    elsif v_checked = 0 then
      update public.checklist_instances
      set status = 'pending',
          completed_at = null,
          completed_by = null
      where id = p_instance_id;

    else
      update public.checklist_instances
      set status = 'in_progress',
          started_at = coalesce(started_at, now()),
          completed_at = null,
          completed_by = null
      where id = p_instance_id;

    end if;

  end if;
end;
$function$;

-- 3. revert_booking_handover: also finds a 'pickup' handover-stage checklist.
CREATE OR REPLACE FUNCTION public.revert_booking_handover(p_booking_id uuid)
 RETURNS void
 LANGUAGE plpgsql
AS $function$
declare
  v_vehicle_id uuid;
  v_checklist_id uuid;
begin
  select vehicle_id into v_vehicle_id
  from bookings
  where id = p_booking_id;

  update bookings
  set status = 'confirmed'
  where id = p_booking_id;

  select id into v_checklist_id
  from checklist_instances
  where booking_id = p_booking_id
    and checklist_type in ('handover', 'pickup')
  order by created_at desc
  limit 1;

  insert into checklist_reopen_history (id, checklist_instance_id, snapshot, reopened_at)
  select gen_random_uuid(),
         ci.id,
         jsonb_build_object(
           'instance', to_jsonb(ci),
           'items', (
             select jsonb_agg(to_jsonb(cit))
             from checklist_instance_items cit
             where cit.instance_id = ci.id
           )
         ),
         now()
  from checklist_instances ci
  where ci.id = v_checklist_id;

  update checklist_instances
  set status = 'pending',
      completed_at = null,
      completed_by = null
  where id = v_checklist_id;

  update checklist_instance_items
  set checked = false,
      checked_at = null,
      checked_by = null,
      issue_flag = false,
      issue_title = null,
      issue_description = null,
      issue_severity = null,
      issue_blocking = false,
      linked_vehicle_issue_id = null
  where instance_id = v_checklist_id;

  perform recalc_vehicle_status(v_vehicle_id);
end;
$function$;

-- 4. prevent_editing_handover_return_after_completion: also locks 'pickup'
--    once the booking is completed.
CREATE OR REPLACE FUNCTION public.prevent_editing_handover_return_after_completion()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_booking_status text;
begin
  if new.booking_id is null then
    return new;
  end if;

  if new.checklist_type not in ('handover','pickup','return') then
    return new;
  end if;

  select b.status
    into v_booking_status
  from public.bookings b
  where b.id = new.booking_id
    and b.company_id = new.company_id;

  if v_booking_status = 'completed'
     and old.status = 'completed'
     and new.status is distinct from old.status then
    raise exception
      'Cannot modify % checklist after the booking has been completed.',
      new.checklist_type;
  end if;

  return new;
end;
$function$;

-- 5. enforce_evidence_photos_append_only: a completed 'pickup' checklist makes
--    handover evidence photos append-only, like 'handover'.
CREATE OR REPLACE FUNCTION public.enforce_evidence_photos_append_only()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  completed_types TEXT[];
  old_meta JSONB;
  new_meta JSONB;
BEGIN
  SELECT COALESCE(array_agg(DISTINCT checklist_type), ARRAY[]::TEXT[])
    INTO completed_types
    FROM public.checklist_instances
    WHERE booking_id = NEW.id
      AND status = 'completed'
      AND checklist_type IN ('handover', 'pickup', 'return');

  IF array_length(completed_types, 1) IS NULL THEN
    RETURN NEW;
  END IF;

  old_meta := COALESCE(OLD.staff_metadata, '{}'::jsonb);
  new_meta := COALESCE(NEW.staff_metadata, '{}'::jsonb);

  IF completed_types && ARRAY['handover', 'pickup']::TEXT[] THEN
    PERFORM public.assert_evidence_group_append_only(old_meta -> 'handover_evidence_photos' -> 'general', new_meta -> 'handover_evidence_photos' -> 'general');
    PERFORM public.assert_evidence_group_append_only(old_meta -> 'handover_evidence_photos' -> 'damage',  new_meta -> 'handover_evidence_photos' -> 'damage');
    PERFORM public.assert_evidence_group_append_only(old_meta -> 'handover_evidence_photos' -> 'id',      new_meta -> 'handover_evidence_photos' -> 'id');
  END IF;

  IF 'return' = ANY(completed_types) THEN
    PERFORM public.assert_evidence_group_append_only(old_meta -> 'return_evidence_photos' -> 'general', new_meta -> 'return_evidence_photos' -> 'general');
    PERFORM public.assert_evidence_group_append_only(old_meta -> 'return_evidence_photos' -> 'damage',  new_meta -> 'return_evidence_photos' -> 'damage');
  END IF;

  RETURN NEW;
END;
$function$;

-- 6. validate_handover_before_on_rent: the office/keys/documents requirement now
--    also applies to 'pickup' (it already counted 'pickup' for the completed check).
CREATE OR REPLACE FUNCTION public.validate_handover_before_on_rent()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
declare
  remaining int;
begin
  if tg_op = 'UPDATE'
     and new.status = 'on_rent'
     and old.status is distinct from new.status
  then
    select count(*)
      into remaining
    from public.checklist_instances ci
    where ci.booking_id = new.id
      and ci.company_id = new.company_id
      and ci.checklist_type in ('handover','pickup')
      and (
        ci.status <> 'completed'
        or (
          ci.checklist_type in ('handover','pickup')
          and (
            coalesce(ci.office_deposit_collected, false) = false
            or coalesce(ci.office_id_verified, false) = false
            or coalesce(ci.office_contract_signed, false) = false
            or coalesce(ci.handover_keys_given, false) = false
            or coalesce(ci.handover_documents_given, false) = false
          )
        )
      );

    if remaining > 0 then
      raise exception 'Cannot move booking to on_rent: handover requirements are not fully completed';
    end if;
  end if;

  return new;
end;
$function$;

COMMIT;
