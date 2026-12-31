'use client';

import { useState } from 'react';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import type { PostgrestError, SupabaseClient } from '@supabase/supabase-js';
import type { ChecklistInstanceType, ChecklistItemType, SyncError } from './types';
import { parseSyncError, isLockError, getPickupAuditDisplayLabel } from './helpers';
import { noDepositNeeded } from '@/lib/checklists/freeStayDeposit';
import { isHandoverStage } from '@/lib/checklists/handoverStage';

interface UseHandoverCompletionProps {
  supabase: SupabaseClient<any>;
  instance: ChecklistInstanceType;
  localInstance: ChecklistInstanceType;
  setLocalInstance: Dispatch<SetStateAction<ChecklistInstanceType>>;
  localItems: ChecklistItemType[];
  isChecklistLocked: boolean;
  setSyncError: Dispatch<SetStateAction<SyncError | null>>;
  setLockNotice: Dispatch<SetStateAction<string | null>>;
  lockMessageFromError: (error: any) => string;
  setPickupDataWarningModal: Dispatch<SetStateAction<{ missing: string[]; onConfirm: () => Promise<void> } | null>>;
  showHandoverSafetyModal: (
    flaggedItems: ChecklistItemType[],
    onConfirm: () => Promise<void>,
    triggerCheckedIds: string[],
    triggerCheckedAt: string,
    triggerCheckedBy: string
  ) => void;
  setHandoverSafetyModal: Dispatch<SetStateAction<{
    flaggedItems: ChecklistItemType[];
    triggerCheckedIds: string[];
    triggerCheckedAt: string;
    triggerCheckedBy: string;
  } | null>>;
  getMissingPickupData: () => string[];
  navigateAfterCompletion: () => void;
  pickupExtrasCheckedRef: MutableRefObject<Record<string, boolean>>;
  /** Serialized single-key write to bookings.staff_metadata (re-reads the row, replaces only its key). */
  patchStaffMeta: (key: string, value: unknown) => Promise<{ error: PostgrestError | null }>;
  /** Express handover: the inspection (audit) rows are optional. */
  skipAuditCheck?: boolean;
  t: (key: string, ...args: any[]) => string;
}

export function useHandoverCompletion({
  supabase,
  instance,
  localInstance,
  setLocalInstance,
  localItems,
  isChecklistLocked,
  setSyncError,
  setLockNotice,
  lockMessageFromError,
  setPickupDataWarningModal,
  showHandoverSafetyModal,
  setHandoverSafetyModal,
  getMissingPickupData,
  navigateAfterCompletion,
  pickupExtrasCheckedRef,
  patchStaffMeta,
  skipAuditCheck = false,
  t,
}: UseHandoverCompletionProps) {
  const [handoverCompleting, setHandoverCompleting] = useState(false);
  const [handoverBlockedError, setHandoverBlockedError] = useState<string | null>(null);

  /**
   * Writes status: 'completed' directly to the DB.
   * Does NOT touch item rows — items must already be in the correct state.
   */
  const doHandoverButtonComplete = async (uid: string) => {
    setHandoverCompleting(true);
    setHandoverBlockedError(null);

    // 238: the office may have cancelled the booking (or set it back to draft) while this phone
    // had the checklist open or offline. Re-read it first: no handover on a booking that isn't live.
    if (instance.booking_id) {
      const companyId = (instance.bookings as { company_id?: string } | null)?.company_id ?? null;
      let q = supabase.from('bookings').select('status').eq('id', instance.booking_id);
      if (companyId) q = q.eq('company_id', companyId);
      const { data: live } = await q.maybeSingle();
      const liveStatus = (live as { status?: string } | null)?.status;
      if (liveStatus === 'cancelled' || liveStatus === 'draft') {
        setHandoverCompleting(false);
        setHandoverBlockedError(t('bookingNotActive'));
        return;
      }
    }

    const now = new Date().toISOString();
    const completionUpdate = {
      status: 'completed',
      started_at: localInstance.started_at ?? now,
      started_by: localInstance.started_by ?? uid,
      completed_at: now,
      completed_by: uid,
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
      setHandoverCompleting(false);
      if (String(error.message ?? '').includes('booking_not_active')) {
        setHandoverBlockedError(t('bookingNotActive'));
      } else if (isLockError(error)) {
        setLockNotice(lockMessageFromError(error));
      } else {
        setSyncError(parseSyncError(error, 'status_sync_failed'));
      }
      return;
    }

    // Transition booking to on_rent and persist handed_over_extras as two separate
    // writes. Once this handover is completed, migration 080's append-only trigger
    // guards bookings.staff_metadata evidence photos for this booking. patchStaffMeta
    // re-reads the row and replaces only handed_over_extras, so a photo another session
    // added is preserved; keeping status a separate statement still means a metadata
    // rejection can never block the on_rent transition itself.
    // The DB trigger on bookings (migration 011) will recompute vehicle readiness.
    // Guarded by .eq('status', 'confirmed') so we never downgrade an already-on-rent booking.
    let stayOnPage = false;
    if (isHandoverStage(instance.checklist_type) && instance.booking_id) {
      const handedOverIds = Object.entries(pickupExtrasCheckedRef.current)
        .filter(([, v]) => v)
        .map(([k]) => k);

      const { data: movedRows, error: statusSyncError } = await supabase
        .from('bookings')
        .update({ status: 'on_rent' })
        .eq('id', instance.booking_id)
        .eq('status', 'confirmed')
        .select('id');

      // 238: no row changed and no error = the booking was not 'confirmed'. Fine when it is
      // already on rent; otherwise say so here instead of moving on as if all went well.
      let notOnRent = false;
      if (!statusSyncError && (movedRows ?? []).length === 0) {
        const { data: now2 } = await supabase.from('bookings').select('status').eq('id', instance.booking_id).maybeSingle();
        notOnRent = (now2 as { status?: string } | null)?.status !== 'on_rent';
      }

      if (statusSyncError || notOnRent) {
        // Checklist is already saved. 238: stay on this page and say so (the booking page also
        // shows the warning), so staff can correct the status instead of moving on unaware.
        const reason = statusSyncError?.message ?? 'booking_not_confirmed';
        console.error(
          '[CamperFlow] Handover status sync failed for booking',
          instance.booking_id,
          '—',
          reason,
          statusSyncError?.code,
        );
        stayOnPage = true;
        try {
          sessionStorage.setItem(
            `cf_status_sync_failed_${instance.booking_id}`,
            JSON.stringify({ at: new Date().toISOString(), error: reason }),
          );
        } catch {
          // sessionStorage unavailable (e.g. private mode) — failure already logged above.
        }
      }

      const { error: metaSyncError } = await patchStaffMeta('handed_over_extras', handedOverIds);

      if (metaSyncError) {
        // Non-fatal: the booking status transition above already succeeded independently.
        // Worst case, handed_over_extras isn't recorded this time — log for follow-up.
        console.error(
          '[CamperFlow] Handover extras sync failed for booking',
          instance.booking_id,
          '—',
          metaSyncError.message,
          metaSyncError.code,
        );
      }
    }

    if (stayOnPage) {
      setHandoverCompleting(false);
      setHandoverBlockedError(t('handoverStatusNotUpdated'));
      return;
    }
    navigateAfterCompletion();
  };

  /**
   * Validates all required fields then writes status: 'completed' directly.
   * Does NOT auto-check unchecked items. Completion is only possible when
   * all visible audit items are already checked.
   */
  const handleHandoverCompleteButton = async () => {
    if (isChecklistLocked || handoverCompleting) return;

    // 1. All visible audit items must be checked (blocking), unless express handover
    const hasUncheckedAudit = !skipAuditCheck && localItems.some(
      (it) =>
        it.template.ui_section === 'checklist_actions' &&
        !it.checked &&
        getPickupAuditDisplayLabel(it.template.label) !== null
    );
    if (hasUncheckedAudit) {
      setHandoverBlockedError(t('handoverErrorAuditIncomplete'));
      return;
    }

    // 2. Office confirmations (contract, ID, deposit) must be complete (blocking)
    if (
      !localInstance.office_contract_signed ||
      !localInstance.office_id_verified ||
      (!localInstance.office_deposit_collected && !noDepositNeeded(localInstance.bookings))
    ) {
      setHandoverBlockedError(t('handoverErrorOfficeIncomplete'));
      return;
    }

    // 3. Handover docs and keys must be confirmed (blocking)
    if (!localInstance.handover_documents_given || !localInstance.handover_keys_given) {
      setHandoverBlockedError(t('handoverErrorHandoverIncomplete'));
      return;
    }

    // 4. Blocking flagged items prevent completion (urgent modal — dismiss only)
    // Requires issue_flag=true so stale issue_blocking rows with no real issue data are ignored.

    const blockingFlagged = localItems.filter(
      (it) => it.issue_flag === true && it.issue_blocking === true
    );
    if (blockingFlagged.length > 0) {
      setHandoverBlockedError(t('handoverErrorBlockingFlags'));
      setHandoverSafetyModal({
        flaggedItems: blockingFlagged,
        triggerCheckedIds: [],
        triggerCheckedAt: '',
        triggerCheckedBy: '',
      });
      return;
    }

    setHandoverBlockedError(null);

    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return;

    const proceedComplete = async () => { await doHandoverButtonComplete(user.id); };

    // 5. Non-blocking vehicle data / photo warning (confirmation modal)
    const missing = getMissingPickupData();
    if (missing.length > 0) {
      const nonBlockingFlagged = localItems.filter(
        (it) => !!it.issue_flag && it.issue_blocking !== true
      );
      setPickupDataWarningModal({
        missing,
        onConfirm: async () => {
          if (nonBlockingFlagged.length > 0) {
            showHandoverSafetyModal(nonBlockingFlagged, proceedComplete, [], '', '');
          } else {
            await proceedComplete();
          }
        },
      });
      return;
    }

    // 6. Non-blocking flagged items: safety confirmation modal
    const nonBlockingFlagged = localItems.filter(
      (it) => !!it.issue_flag && it.issue_blocking !== true
    );
    if (nonBlockingFlagged.length > 0) {
      showHandoverSafetyModal(nonBlockingFlagged, proceedComplete, [], '', '');
      return;
    }

    await proceedComplete();
  };

  return {
    handoverCompleting,
    handoverBlockedError,
    setHandoverBlockedError,
    handleHandoverCompleteButton,
  };
}
