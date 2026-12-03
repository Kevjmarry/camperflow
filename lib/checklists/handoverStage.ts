/**
 * The handover stage (vehicle handed to the guest) is stored under two checklist types:
 * 'handover' (older instances) and 'pickup' (the default template type since migration
 * 044, and what most companies' templates use now). They are the same stage — always
 * check with this helper, never compare to one of the strings directly.
 *
 * The database side mirrors this with `checklist_type IN ('handover','pickup')`
 * (migration 082).
 */
export const HANDOVER_STAGE_TYPES = ['handover', 'pickup'] as const;

export type HandoverStageType = (typeof HANDOVER_STAGE_TYPES)[number];

export function isHandoverStage(type: string | null | undefined): type is HandoverStageType {
  return type === 'handover' || type === 'pickup';
}

/** Handover stage or return — the two stages with office confirmations and evidence locks. */
export function isHandoverOrReturn(type: string | null | undefined): boolean {
  return isHandoverStage(type) || type === 'return';
}
