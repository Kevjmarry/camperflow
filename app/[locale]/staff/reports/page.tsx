import PageContainer from '@/components/PageContainer'
import EarningsReport from '@/components/staff/reports/EarningsReport'
import PaymentsTools from '@/components/staff/reports/PaymentsTools'
import VouchersReport from '@/components/staff/reports/VouchersReport'
import OccupancyReport from '@/components/staff/reports/OccupancyReport'
import MoneyToDo from '@/components/staff/reports/MoneyToDo'
import JobPayReport from '@/components/staff/reports/JobPayReport'
import ReportsJump from '@/components/staff/reports/ReportsJump'
import { createClient } from '@/lib/supabase/server'

// Reports → Earnings (finance page, migration 157): what the company and each van earn.
// Managers and admins only (checked in the component; data is company-scoped under RLS).
// The reports open on the company's "today" (get_company_now, migration 063): the demo
// company's frozen day, the real day for everyone else.
async function companyToday(): Promise<string | undefined> {
  try {
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return undefined
    const { data: profile } = await supabase.from('staff_profiles').select('company_id').eq('auth_user_id', user.id).maybeSingle()
    if (!profile?.company_id) return undefined
    const companyId = profile.company_id as string
    const [{ data: now }, { data: s }] = await Promise.all([
      supabase.rpc('get_company_now', { p_company_id: companyId }),
      supabase.from('company_settings').select('company_timezone').eq('id', companyId).maybeSingle(),
    ])
    if (typeof now !== 'string' || Number.isNaN(Date.parse(now))) return undefined
    let tz = 'UTC'
    try { if (s?.company_timezone) { new Intl.DateTimeFormat('en-CA', { timeZone: s.company_timezone as string }); tz = s.company_timezone as string } } catch { /* bad zone: UTC */ }
    return new Date(now).toLocaleDateString('en-CA', { timeZone: tz })
  } catch {
    return undefined
  }
}

export default async function ReportsPage() {
  const today = await companyToday()
  return (
    <PageContainer maxWidth="1100px">
      {/* Usability PR 5: the money jobs first, then one row of tabs to jump to each report. */}
      <MoneyToDo today={today} />
      <ReportsJump />
      <EarningsReport today={today} />
      <OccupancyReport today={today} />
      <PaymentsTools today={today} />
      <VouchersReport today={today} />
      <JobPayReport today={today} />
    </PageContainer>
  )
}
