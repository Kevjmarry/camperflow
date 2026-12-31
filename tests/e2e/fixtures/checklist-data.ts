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
  /** 'pickup' or 'handover' — the same stage under either type (lib/checklists/handoverStage.ts). */
  handoverType: string;
  returnId: string;
  /** Extras recorded as handed over, so the return checklist shows "Extras returned". */
  extrasIds: string[];
};

export async function createTestBooking(
  client: SupabaseClient,
  /** Override the default far-future dates, e.g. a past pickup for missed-handover tests. */
  dates?: { pickupAt: Date; returnAt: Date },
  /** Booking status at insert (checklists are provisioned for confirmed and on_rent). */
  status: 'confirmed' | 'on_rent' = 'confirmed',
): Promise<TestBooking> {

  const { data: settings } = await client
    .from('company_settings')
    .select('extras_catalog')
    .eq('id', DEMO_COMPANY_ID)
    .maybeSingle();
  const extrasIds = ((settings?.extras_catalog ?? []) as { id: string }[]).slice(0, 2).map((e) => e.id);
  if (extrasIds.length < 2) throw new Error('Demo company needs at least 2 extras in extras_catalog for the extras tests');

  // Far-future dates, shifted per run, so the booking never collides with real demo bookings.
  const stamp = Date.now();
  const pickup = dates?.pickupAt ?? new Date(Date.UTC(2031, 0, 1) + (stamp % 300) * 86_400_000);
  const ret = dates?.returnAt ?? new Date(pickup.getTime() + 7 * 86_400_000);
  const bookingNumber = `${E2E_BOOKING_PREFIX}${stamp}`;

  // A demo vehicle that is free at these times: the database refuses double bookings
  // (migration 134), and other tests' bookings or the demo's own may hold the first vehicle.
  const { data: vehicles, error: vehicleError } = await client
    .from('vehicles')
    .select('id')
    .eq('company_id', DEMO_COMPANY_ID)
    .order('name');
  if (vehicleError || !vehicles?.length) throw new Error(`No demo vehicle found: ${vehicleError?.message ?? ''}`);
  const { data: busy, error: busyError } = await client
    .from('bookings')
    .select('vehicle_id')
    .eq('company_id', DEMO_COMPANY_ID)
    .not('status', 'in', '(draft,cancelled)')
    .lt('pickup_at', ret.toISOString())
    .gt('return_at', pickup.toISOString());
  if (busyError) throw new Error(`Could not check vehicle availability: ${busyError.message}`);
  const taken = new Set((busy ?? []).map((b) => b.vehicle_id as string | null));
  // All busy (e.g. the demo fleet is out today): no vehicle. Checklists don't need one.
  const vehicle = vehicles.find((v) => !taken.has(v.id as string)) ?? null;

  const { data: booking, error: bookingError } = await client
    .from('bookings')
    .insert({
      company_id: DEMO_COMPANY_ID,
      booking_number: bookingNumber,
      status,
      pickup_at: pickup.toISOString(),
      return_at: ret.toISOString(),
      vehicle_id: vehicle?.id ?? null,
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
  const handover = instances?.find((i) => i.checklist_type === 'handover' || i.checklist_type === 'pickup');
  const handoverId = handover?.id;
  const returnId = instances?.find((i) => i.checklist_type === 'return')?.id;
  if (!handoverId || !returnId) {
    throw new Error(`Test booking has no handover/return checklist (got: ${JSON.stringify(instances)})`);
  }

  return { bookingId: booking.id, bookingNumber, handoverId, handoverType: handover!.checklist_type, returnId, extrasIds };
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

  // A return follows the handover: the van is out. Since 238, finishing a return on a booking that
  // never went on rent (and has no completed handover) is refused at the booking step.
  const r4 = await client
    .from('bookings')
    .update({ status: 'on_rent' })
    .eq('id', tb.bookingId)
    .eq('company_id', DEMO_COMPANY_ID)
    .in('status', ['confirmed', 'on_rent']);
  if (r4.error) throw new Error(`prep return on_rent: ${r4.error.message}`);
}

/**
 * Puts the test handover-stage checklist one click away from completion: every
 * audit row ticked, office/handover confirmations set, vehicle data and one
 * evidence photo recorded. The photo path is a placeholder (completion only checks
 * that a photo is recorded); no file is uploaded.
 */
export async function prepareHandoverForCompletion(
  client: SupabaseClient,
  tb: TestBooking,
  /** Leave the inspection (audit) rows unticked, e.g. for express handover tests. */
  opts: { skipAudit?: boolean } = {},
) {
  const now = new Date().toISOString();
  const { data: items, error: itemsError } = await client
    .from('checklist_instance_items')
    .select('id, template:checklist_template_items!template_item_id(ui_section)')
    .eq('instance_id', tb.handoverId);
  if (itemsError) throw new Error(`load handover items: ${itemsError.message}`);
  const auditIds = (items ?? [])
    .filter((i) => (i.template as unknown as { ui_section: string } | null)?.ui_section === 'checklist_actions')
    .map((i) => i.id);
  if (auditIds.length === 0) throw new Error('handover checklist has no audit rows');
  if (!opts.skipAudit) {
    const h1 = await client
      .from('checklist_instance_items')
      .update({ checked: true, checked_at: now })
      .in('id', auditIds);
    if (h1.error) throw new Error(`prep handover items: ${h1.error.message}`);
  }

  const h2 = await client
    .from('checklist_instances')
    .update({
      office_contract_signed: true,
      office_id_verified: true,
      office_deposit_collected: true,
      handover_documents_given: true,
      handover_keys_given: true,
    })
    .eq('id', tb.handoverId)
    .eq('company_id', DEMO_COMPANY_ID);
  if (h2.error) throw new Error(`prep handover instance: ${h2.error.message}`);

  const { data: b } = await client
    .from('bookings')
    .select('staff_metadata')
    .eq('id', tb.bookingId)
    .eq('company_id', DEMO_COMPANY_ID)
    .single();
  const h3 = await client
    .from('bookings')
    .update({
      staff_metadata: {
        ...(b?.staff_metadata ?? {}),
        handover_vehicle_data: { km: '12345', fuel: 'Full', adblue: 'Full' },
        handover_evidence_photos: {
          general: [{ path: `e2e/${tb.bookingNumber}/placeholder.jpg`, rotation: 0 }],
          damage: [],
          id: [],
        },
      },
    })
    .eq('id', tb.bookingId)
    .eq('company_id', DEMO_COMPANY_ID);
  if (h3.error) throw new Error(`prep handover metadata: ${h3.error.message}`);
}

/** A demo vehicle with no booking between these times (drafts and cancelled don't count), or null. */
export async function freeDemoVehicle(client: SupabaseClient, from: Date, to: Date): Promise<string | null> {
  const [{ data: vehicles }, { data: busy }] = await Promise.all([
    client.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).order('name'),
    client.from('bookings').select('vehicle_id').eq('company_id', DEMO_COMPANY_ID)
      .not('status', 'in', '(draft,cancelled)').lt('pickup_at', to.toISOString()).gt('return_at', from.toISOString()),
  ]);
  const taken = new Set((busy ?? []).map((b) => b.vehicle_id as string | null));
  return ((vehicles ?? []).find((v) => !taken.has(v.id as string))?.id as string | undefined) ?? null;
}


/** The demo company's clock in ms: Alpine's frozen demo date (get_company_now), real time elsewhere.
 *  Guest report and photo windows follow it (migration 197). */
export async function companyNowMs(client: SupabaseClient): Promise<number> {
  const { data, error } = await client.rpc('get_company_now', { p_company_id: DEMO_COMPANY_ID });
  if (error) throw new Error(`get_company_now: ${error.message}`);
  return new Date(data as string).getTime();
}
