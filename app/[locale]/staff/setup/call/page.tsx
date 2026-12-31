import { redirect } from 'next/navigation'
import PageContainer from '@/components/PageContainer'
import CallChecklistClient from '@/components/staff/CallChecklistClient'
import { getCallChecklist } from '@/lib/staff/callChecklist'

// Onboarding call checklist (support access PR 2): managers, admins and CamperFlow support inside
// the company. Everything else goes back to Operations.
export default async function CallChecklistPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params
  const data = await getCallChecklist(locale)
  if (!data) redirect(`/${locale}/staff/operations`)
  return (
    <PageContainer maxWidth="1400px">
      <CallChecklistClient data={data} />
    </PageContainer>
  )
}
