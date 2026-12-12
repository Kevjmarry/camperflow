import { NextResponse } from 'next/server'
import { createClient as createServerClient } from '@/lib/supabase/server'
import { demoSnapshotPayload } from '@/lib/demo/snapshotPayload'
import { ALPINE_COMPANY_ID, SNAPSHOT_CAPTURED_AT } from '@/lib/demo/alpine-snapshot'

export async function POST(req: Request) {
  const supabase = await createServerClient()

  const { data: { user }, error: authError } = await supabase.auth.getUser()
  if (authError || !user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const { data: profile, error: profileError } = await supabase
    .from('staff_profiles')
    .select('company_id')
    .eq('auth_user_id', user.id)
    .single()

  if (profileError || !profile) {
    return NextResponse.json({ error: 'Profile not found' }, { status: 403 })
  }

  if (profile.company_id !== ALPINE_COMPANY_ID) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const cid = ALPINE_COMPANY_ID
  const body = await req.json().catch(() => ({}))

  // ── STEP 2: CONFIRM RESTORE ────────────────────────────────────────────────
  // One transaction in the database, as the signed-in manager (migration 146): it either
  // restores everything or nothing. No service-role key.
  if (body?.confirmRestore === true) {
    const { data, error } = await supabase.rpc('demo_restore', { p_snapshot: demoSnapshotPayload(), p_dry_run: false })
    if (error) {
      return NextResponse.json({ error: error.message || 'Restore failed' }, { status: error.code === '42501' ? 403 : 500 })
    }
    // Demo plan view (migration 164): the reset always ends on Complete (both add-ons on).
    const { error: planErr } = await supabase.rpc('demo_set_addons', { p_online_booking: true, p_digital_contracts: true })
    if (planErr) console.error('[demo/reset] could not switch the add-ons back on', planErr.message)
    return NextResponse.json({ restored: true, counts: (data as { counts?: unknown } | null)?.counts ?? null })
  }

  // ── STEP 1: DRY-RUN ───────────────────────────────────────────────────────
  // Phase 1: tables with a direct company_id column
  const [bookingsRes, instancesRes, blocksRes, feedbackRes, vehiclesRes] = await Promise.all([
    supabase.from('bookings').select('id', { count: 'exact', head: true }).eq('company_id', cid),
    supabase.from('checklist_instances').select('id').eq('company_id', cid),
    supabase.from('vehicle_blocks').select('id', { count: 'exact', head: true }).eq('company_id', cid),
    supabase.from('guest_feedback').select('id', { count: 'exact', head: true }).eq('company_id', cid),
    supabase.from('vehicles').select('id').eq('company_id', cid),
  ])

  const instanceIds = (instancesRes.data ?? []).map((r: { id: string }) => r.id)
  const vehicleIds  = (vehiclesRes.data ?? []).map((r: { id: string }) => r.id)

  // Phase 2: tables joined via parent IDs (no direct company_id column)
  const zero = { count: 0 as number | null }
  const [itemsRes, complianceRes, issuesRes] = await Promise.all([
    instanceIds.length > 0
      ? supabase.from('checklist_instance_items').select('id', { count: 'exact', head: true }).in('instance_id', instanceIds)
      : Promise.resolve(zero),
    vehicleIds.length > 0
      ? supabase.from('vehicle_compliance').select('id', { count: 'exact', head: true }).in('vehicle_id', vehicleIds)
      : Promise.resolve(zero),
    vehicleIds.length > 0
      ? supabase.from('vehicle_issues').select('id', { count: 'exact', head: true }).in('vehicle_id', vehicleIds)
      : Promise.resolve(zero),
  ])

  // Compare with what the restore actually puts back: the snapshot WITH the demo story (closed
  // winter days, story issues and feedback...), not the bare base snapshot.
  const restored = demoSnapshotPayload()
  const n = (table: string) => (restored[table] ?? []).length
  const counts = {
    bookings:                 { current: bookingsRes.count   ?? 0, snapshot: n('bookings') },
    checklist_instances:      { current: instanceIds.length,       snapshot: n('checklist_instances') },
    checklist_instance_items: { current: itemsRes.count     ?? 0, snapshot: n('checklist_instance_items') },
    vehicle_blocks:           { current: blocksRes.count    ?? 0, snapshot: n('vehicle_blocks') },
    vehicle_compliance:       { current: complianceRes.count ?? 0, snapshot: n('vehicle_compliance') },
    vehicle_issues:           { current: issuesRes.count    ?? 0, snapshot: n('vehicle_issues') },
    guest_feedback:           { current: feedbackRes.count  ?? 0, snapshot: n('guest_feedback') },
    vehicles:                 { current: vehicleIds.length,        snapshot: n('vehicles') },
  }

  const needsConfirmation = Object.values(counts).some(
    ({ current, snapshot }) => current !== snapshot,
  )

  return NextResponse.json({
    dryRun: true,
    snapshotCapturedAt: SNAPSHOT_CAPTURED_AT,
    needsConfirmation,
    counts,
  })
}
