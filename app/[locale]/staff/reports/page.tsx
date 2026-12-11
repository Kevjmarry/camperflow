import PageContainer from '@/components/PageContainer'
import EarningsReport from '@/components/staff/reports/EarningsReport'

// Reports → Earnings (finance page, migration 157): what the company and each van earn.
// Managers and admins only (checked in the component; data is company-scoped under RLS).
export default function ReportsPage() {
  return (
    <PageContainer maxWidth="1100px">
      <EarningsReport />
    </PageContainer>
  )
}
