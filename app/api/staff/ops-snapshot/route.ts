import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { withRequestOnce } from '@/lib/server/requestOnce'
import { getOpsPickupsToday } from '@/lib/staff/operations/getOpsPickupsToday'
import { getOpsUpcomingPickups } from '@/lib/staff/operations/getOpsUpcomingPickups'
import { getOpsUpcomingReturns } from '@/lib/staff/operations/getOpsUpcomingReturns'
import { getOpsInvoiceReminders } from '@/lib/staff/operations/getOpsInvoiceReminders'
import { getOpsCompletedBookings } from '@/lib/staff/operations/getOpsCompletedBookings'
import { getOpsBlockedVehicles } from '@/lib/staff/operations/getOpsBlockedVehicles'
import { getOpsOnRentNow } from '@/lib/staff/operations/getOpsOnRentNow'
import { getOpsBookingTimeline } from '@/lib/staff/operations/getOpsBookingTimeline'
import { opsViewer } from '@/lib/staff/operations/opsLookups'
import { hideGuests } from '@/lib/staff/operations/hideGuests'

// Speed (Kevin 2026-12-25): the 8 loaders share one sign-in check, company, date and time zone.
export async function GET() {
  return withRequestOnce(snapshot)
}

async function snapshot() {
  const supabase = await createClient()
  const { data: { user }, error: authError } = await supabase.auth.getUser()
  if (authError || !user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  // Worker data limits (247): the same rules as the Operations page. Invoice reminders (money,
  // guest phones) only for managers; guest names and phones hidden for everyone else.
  const { manager } = await opsViewer()
  const settled = await Promise.allSettled([
    getOpsPickupsToday(),
    getOpsUpcomingPickups(),
    getOpsUpcomingReturns(),
    manager ? getOpsInvoiceReminders() : Promise.resolve([]),
    getOpsCompletedBookings(),
    getOpsBlockedVehicles(),
    getOpsOnRentNow(),
    getOpsBookingTimeline(),
  ])

  const firstFailure = settled.find((r) => r.status === 'rejected')
  if (firstFailure) {
    const reason = (firstFailure as PromiseRejectedResult).reason
    return NextResponse.json(
      { error: reason?.message ?? 'Loader failed' },
      { status: 500 },
    )
  }

  const [
    pickups,
    upcomingPickups,
    upcomingReturns,
    invoiceReminders,
    completed,
    blockedVehicles,
    onRentNow,
    timelineData,
  ] = settled.map((r) => {
    const value = (r as PromiseFulfilledResult<unknown>).value
    return manager ? value : hideGuests(value)
  })

  return NextResponse.json(
    { pickups, upcomingPickups, upcomingReturns, invoiceReminders, completed, blockedVehicles, onRentNow, timelineData },
    { headers: { 'Cache-Control': 'no-store' } },
  )
}
