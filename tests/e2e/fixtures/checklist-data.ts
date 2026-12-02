import type { SupabaseClient } from '@supabase/supabase-js';
import { DEMO_COMPANY_ID, E2E_BOOKING_PREFIX } from './demo-guard';

// Test data for the checklist save-reliability suite.
//
// Creates ONE throwaway booking in the demo company per run. Inserting a confirmed
// booking auto-provisions its handover/return/cleaning/mechanical checklists
// (migration 077), so no snapshot booking is ever modified. Every query is scoped by
// DEMO_COMPANY_ID on top of RLS.

export type TestBooking = {
  bookingId: string;
  bookingNumber: string;
  handoverId: string;
  returnId: string;
  /** Extras recorded as handed over, so the return checklist shows "Extras returned". */
  extrasIds: string[];
};

export async function createTestBooking(client: SupabaseClient): Promise<TestBooking> {
  const { data: vehicle, error: vehicleError } = await client
    .from('vehicles')
    .select('id, company_id')
    .eq('company_id', DEMO_COMPANY_ID)
    .limit(1)
    .single();
  if (vehicleError || !vehicle) throw new Error(`No demo vehicle found: ${vehicleError?.message ?? ''}`);

  const { data: settings } = await client
    .from('company_settings')
    .select('extras_catalog')
    .eq('id', DEMO_COMPANY_ID)
    .maybeSingle();
  const extrasIds = ((settings?.extras_catalog ?? []) as { id: string }[]).slice(0, 2).map((e) => e.id);
  if (extrasIds.length < 2) throw new Error('Demo company needs at least 2 extras in extras_catalog for the extras tests');

  // Far-future dates, shifted per run, so the booking never collides with real demo bookings.
  const stamp = Date.now();
  const pickup = new Date(Date.UTC(2031, 0, 1) + (stamp % 300) * 86_400_000);
  const ret = new Date(pickup.getTime() + 7 * 86_400_000);
  const bookingNumber = `${E2E_BOOKING_PREFIX}${stamp}`;

  const { data: booking, error: bookingError } = await client
    .from('bookings')
    .insert({
      company_id: DEMO_COMPANY_ID,
      booking_number: bookingNumber,
      status: 'confirmed',
      pickup_at: pickup.toISOString(),
      return_at: ret.toISOString(),
      vehicle_id: vehicle.id,
      customer_name: 'E2E Test Customer',
      customer_phone: '+000000000',
      internal_notes: 'Created by the Playwright e2e suite (checklist-save-reliability). Safe to delete.',
      staff_metadata: { handed_over_extras: extrasIds },
    })
    .select('id, company_id')
    .single();
  if (bookingError || !booking) throw new Error(`Could not create test booking: ${bookingError?.message ?? ''}`);
  if (booking.company_id !== DEMO_COMPANY_ID) throw new Error('Test booking was not created in the demo company — aborting');

  const { data: instances, error: instancesError } = await client
    .from('checklist_instances')
    .select('id, checklist_type')
    .eq('company_id', DEMO_COMPANY_ID)
    .eq('booking_id', booking.id);
  if (instancesError) throw new Error(`Could not load test checklists: ${instancesError.message}`);
  // The handover-stage checklist is provisioned as 'pickup' on the live DB (older
  // template) and 'handover' per migration 077 — the screen treats both the same.
  const handoverId = instances?.find((i) => i.checklist_type === 'handover' || i.checklist_type === 'pickup')?.id;
  const returnId = instances?.find((i) => i.checklist_type === 'return')?.id;
  if (!handoverId || !returnId) {
    throw new Error(`Test booking has no handover/return checklist (got: ${JSON.stringify(instances)})`);
  }

  return { bookingId: booking.id, bookingNumber, handoverId, returnId, extrasIds };
}

/** Puts the test return checklist in a state that passes completion validation. */
export async function prepareReturnForCompletion(client: SupabaseClient, tb: TestBooking) {
  const r1 = await client
    .from('checklist_instance_items')
    .update({ checked: true, checked_at: new Date().toISOString() })
    .eq('instance_id', tb.returnId);
  if (r1.error) throw new Error(`prep return items: ${r1.error.message}`);

  const r2 = await client
    .from('checklist_instances')
    .update({
      return_keys_received: true,
      return_documents_received: true,
      return_contract_closed: true,
      return_deposit_status: 'returned',
    })
    .eq('id', tb.returnId)
    .eq('company_id', DEMO_COMPANY_ID);
  if (r2.error) throw new Error(`prep return instance: ${r2.error.message}`);

  // Single-key merge into staff_metadata (same principle as patchStaffMeta).
  const { data: b } = await client
    .from('bookings')
    .select('staff_metadata')
    .eq('id', tb.bookingId)
    .eq('company_id', DEMO_COMPANY_ID)
    .single();
  const r3 = await client
    .from('bookings')
    .update({ staff_metadata: { ...(b?.staff_metadata ?? {}), extras_returned: tb.extrasIds } })
    .eq('id', tb.bookingId)
    .eq('company_id', DEMO_COMPANY_ID);
  if (r3.error) throw new Error(`prep return extras: ${r3.error.message}`);
}
