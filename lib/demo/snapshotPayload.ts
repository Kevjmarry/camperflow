import {
  bookings,
  checklistInstances,
  checklistInstanceItems,
  vehicleBlocks,
  vehicleCompliance,
  vehicleIssues,
  guestFeedback,
  vehicles,
  companySettings,
} from './alpine-snapshot'
import { applyStoryPart1, applyStoryPart2, applyStoryPart3, applyStoryPart4 } from './story'

/**
 * The Alpine demo snapshot as demo_restore (migration 146) takes it: { table: rows }.
 * Only the tables named here are replaced; everything else in the company is left alone.
 */
export function demoSnapshotPayload(): Record<string, unknown[]> {
  return applyStoryPart4(applyStoryPart3(applyStoryPart2(applyStoryPart1({
    vehicles,
    bookings,
    vehicle_blocks: vehicleBlocks,
    vehicle_compliance: vehicleCompliance,
    checklist_instances: checklistInstances,
    vehicle_issues: vehicleIssues,
    checklist_instance_items: checklistInstanceItems,
    guest_feedback: guestFeedback,
    company_settings: companySettings,
  }))))
}
