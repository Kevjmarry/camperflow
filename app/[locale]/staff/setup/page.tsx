import { redirect } from 'next/navigation'
import PageContainer from '@/components/PageContainer'
import SetupGuideClient from '@/components/staff/SetupGuideClient'
import { getSetupGuide } from '@/lib/staff/getSetupProgress'

// Setup guide (154): every step of setting up a company, in order, with a short explanation, an
// automatic tick, and "Skip, I'll come back to it". Managers and admins only.
export default async function SetupGuidePage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params
  const guide = await getSetupGuide(locale)
  if (!guide) redirect(`/${locale}/staff/operations`)
  return (
    <PageContainer maxWidth="1400px">
      <SetupGuideClient guide={guide} />
    </PageContainer>
  )
}
