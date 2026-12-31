'use client';

import { useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import type { PostgrestError, SupabaseClient } from '@supabase/supabase-js';
import type { ChecklistInstanceType, ChecklistItemType, SyncError } from './types';
import type { EquipmentState } from './EquipmentChecklistSection';
import { parseSyncError, isLockError, getReturnAuditDisplayLabel } from './helpers';
import { noDepositNeeded } from '@/lib/checklists/freeStayDeposit';
import { HANDOVER_STAGE_TYPES } from '@/lib/checklists/handoverStage';

interface UseReturnCompletionProps {
  supabase: SupabaseClient<any>;
  instance: ChecklistInstanceType;
  localInstance: ChecklistInstanceType;
  setLocalInstance: Dispatch<SetStateAction<ChecklistInstanceType>>;
  localItems: ChecklistItemType[];
  isChecklistLocked: boolean;
  setSyncError: Dispatch<SetStateAction<SyncError | null>>;
  setLockNotice: Dispatch<SetStateAction<string | null>>;
  lockMessageFromError: (error: any) => string;
  showReturnModal: (urgentItems: ChecklistItemType[], onConfirm: () => Promise<void>) => void;
  navigateAfterCompletion: () => void;
  returnExtrasIds: string[];
  extrasChecked: Record<string, boolean>;
  /** Extras phase 5: the booking's equipment list (when it has saved extras); every item must be marked. */
  equipment?: EquipmentState;
  /** Serialized single-key write to bookings.staff_metadata — used to flush extras_returned before completion. */
  patchStaffMeta: (key: string, value: unknown) => Promise<{ error: PostgrestError | null }>;
  t: (key: string, ...args: any[]) => string;
}

/** One thing still missing before a return can be finished. The finish bar counts these and jumps to
 *  them; handleReturnCompleteButton refuses with the first one's message (one rule set, PR 3 2026-12-31). */
export type ReturnMissing =
  | { key: 'audit'; itemId: string }
  | { key: 'equipment' | 'extras' | 'keys' | 'documents' | 'deposit' };

export function getReturnMissing({ localItems, localInstance, equipment, returnExtrasIds, extrasChecked }: {
  localItems: ChecklistItemType[];
  localInstance: ChecklistInstanceType;
  equipment?: EquipmentState;
  returnExtrasIds: string[];
  extrasChecked: Record<string, boolean>;
}): ReturnMissing[] {
  const out: ReturnMissing[] = [];
  for (const it of localItems) {
    if (it.template.ui_section === 'checklist_actions' && !it.checked && getReturnAuditDisplayLabel(it.template.label) !== null) {
      out.push({ key: 'audit', itemId: it.id });
    }
  }
  if (equipment?.mode === 'new' && equipment.incomplete > 0) out.push({ key: 'equipment' });
  if (equipment?.mode !== 'new' && equipment?.mode !== 'loading' && returnExtrasIds.some((id) => !extrasChecked[id])) out.push({ key: 'extras' });
  if (!localInstance.return_keys_received) out.push({ key: 'keys' });
  if (!localInstance.return_documents_received) out.push({ key: 'documents' });
  // "Contract closed" is set by finishing the return itself (PR 3), so it never blocks.
  if (!localInstance.return_deposit_status && !noDepositNeeded(localInstance.bookings)) out.push({ key: 'deposit' });
  return out;
}

export function useReturnCompletion({
  supabase,
  instance,
  localInstance,
  setLocalInstance,
  localItems,
  isChecklistLocked,
  setSyncError,
  setLockNotice,
  lockMessageFromError,
  showReturnModal,
  navigateAfterCompletion,
  returnExtrasIds,
  extrasChecked,
  equipment,
  patchStaffMeta,
  t,
}: UseReturnCompletionProps) {
  const [returnCompleting, setReturnCompleting] = useState(false);
  const [returnBlockedError, setReturnBlockedError] = useState<string | null>(null);

  /**
   * Writes status: 'completed' directly to the DB.
   * Does NOT touch item rows — items must already be in the correct state.
   */
  const doReturnButtonComplete = async (uid: string) => {
    setReturnCompleting(true);
    setReturnBlockedError(null);

    // 238: the office may have cancelled the booking (or set it back to draft) meanwhile. Re-read
    // it first: no return on a booking that isn't live.
    if (instance.booking_id) {
      const companyId = (instance.bookings as { company_id?: string } | null)?.company_id ?? null;
      let q = supabase.from('bookings').select('status').eq('id', instance.booking_id);
      if (companyId) q = q.eq('company_id', companyId);
      const { data: live } = await q.maybeSingle();
      const liveStatus = (live as { status?: string } | null)?.status;
      if (liveStatus === 'cancelled' || liveStatus === 'draft') {
        setReturnCompleting(false);
        setReturnBlockedError(t('bookingNotActive'));
        return;
      }
    }

    // Flush extras_returned to bookings.staff_metadata before completing.
    // The caller already awaited the save queue; this re-asserts the final value
    // through the same serialized single-key writer so it can't clobber other keys.
    if (instance.booking_id) {
      const returnedIds = Object.entries(extrasChecked).filter(([, v]) => v).map(([k]) => k);
      // Best-effort — don't abort completion if this write fails (extras are supplementary)
      await patchStaffMeta('extras_returned', returnedIds);
    }

    const now = new Date().toISOString();
    const completionUpdate = {
      status: 'completed',
      started_at: localInstance.started_at ?? now,
      started_by: localInstance.started_by ?? uid,
      completed_at: now,
      completed_by: uid,
      // Finishing the return closes the contract (PR 3, 2026-12-31): no separate tick needed.
      return_contract_closed: true,
    };

    setLocalInstance((prev) => ({ ...prev, ...completionUpdate }));
    setSyncError(null);
    setLockNotice(null);

    const { error } = await supabase
      .from('checklist_instances')
      .update(completionUpdate)
      .eq('id', instance.id);

    if (error) {
      setLocalInstance(localInstance);
      setReturnCompleting(false);
      if (String(error.message ?? '').includes('booking_not_active')) {
        setReturnBlockedError(t('bookingNotActive'));
      } else if (isLockError(error)) {
        setLockNotice(lockMessageFromError(error));
      } else {
        setSyncError(parseSyncError(error, 'status_sync_failed'));
      }
      return;
    }

    let curStatusProblem = false;
    if (instance.checklist_type === 'return' && instance.booking_id) {
      // The booking leaves "on rent". Retried once; if it still fails, stay on the page and say so
      // (the checklist itself is already completed), instead of leaving the booking on rent unseen.
      const closeBooking = () => supabase
        .from('bookings')
        .update({ status: 'completed' })
        .eq('id', instance.booking_id!)
        .eq('status', 'on_rent')
        .select('id');
      let { data: closed, error: bookingError } = await closeBooking();
      if (bookingError) ({ data: closed, error: bookingError } = await closeBooking());
      // 238: no row changed = the booking was not on rent (e.g. the handover's on_rent write
      // failed). If it is still 'confirmed' with its handover done, close it directly.
      if (!bookingError && (closed ?? []).length === 0) {
        const companyId = (instance.bookings as { company_id?: string } | null)?.company_id ?? null;
        let sq = supabase.from('bookings').select('status').eq('id', instance.booking_id);
        if (companyId) sq = sq.eq('company_id', companyId);
        const { data: cur } = await sq.maybeSingle();
        const curStatus = (cur as { status?: string } | null)?.status;
        if (curStatus === 'confirmed') {
          let hq = supabase.from('checklist_instances').select('id', { count: 'exact', head: true })
            .eq('booking_id', instance.booking_id).in('checklist_type', [...HANDOVER_STAGE_TYPES]).eq('status', 'completed');
          if (companyId) hq = hq.eq('company_id', companyId);
          const { count: handoverDone } = await hq;
          if ((handoverDone ?? 0) > 0) {
            let uq = supabase.from('bookings').update({ status: 'completed' })
              .eq('id', instance.booking_id).eq('status', 'confirmed');
            if (companyId) uq = uq.eq('company_id', companyId);
            const { data: fixed, error: fixError } = await uq.select('id');
            if (fixError) bookingError = fixError;
            else if ((fixed ?? []).length === 0) curStatusProblem = true;
          } else {
            curStatusProblem = true;
          }
        } else if (curStatus !== 'completed') {
          curStatusProblem = true;
        }
      }
      if (curStatusProblem) {
        setReturnCompleting(false);
        setReturnBlockedError(t('returnStatusNotUpdated'));
        return;
      }
      if (bookingError) {
        setReturnCompleting(false);
        setSyncError(parseSyncError(bookingError, 'status_sync_failed'));
        return;
      }
    }

    navigateAfterCompletion();
  };

  /**
   * Validates all return-specific required fields then writes status: 'completed'.
   * Does NOT auto-check unchecked items. Completion is only possible when
   * all visible return audit items are already checked.
   */
  const handleReturnCompleteButton = async () => {
    if (isChecklistLocked || returnCompleting) return;

    // Everything still missing, in page order (the same list the finish bar counts).
    if (equipment?.mode === 'loading') return;
    const missing = getReturnMissing({ localItems, localInstance, equipment, returnExtrasIds, extrasChecked });
    const first = missing[0];
    if (first) {
      setReturnBlockedError(t(
        first.key === 'audit' ? 'returnErrorAuditIncomplete'
        : first.key === 'equipment' ? 'equipment.errors.incomplete'
        : first.key === 'extras' ? 'returnErrorExtrasIncomplete'
        : first.key === 'deposit' ? 'returnErrorDepositRequired'
        : 'returnErrorCloseIncomplete'));
      return;
    }

    setReturnBlockedError(null);

    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return;

    // Urgent/blocking flags: show notification modal (both buttons still complete).
    // Attention-only flags: complete immediately with no modal.
    const urgentItems = localItems.filter((it) => it.issue_flag === true && it.issue_blocking === true);
    if (urgentItems.length > 0) {
      showReturnModal(urgentItems, async () => doReturnButtonComplete(user.id));
      return;
    }

    await doReturnButtonComplete(user.id);
  };

  return {
    returnCompleting,
    returnBlockedError,
    setReturnBlockedError,
    handleReturnCompleteButton,
  };
}
