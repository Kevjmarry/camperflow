import { headers } from 'next/headers'
import PageContainer from '@/components/PageContainer'
import AnalyticsHelpSections from '@/components/help/AnalyticsHelpSections'

// Help: connect the booking widget to Google Analytics, Google Ads, Tag Manager or Meta (widget
// analytics step 1). Static text with the exact event names; nothing is saved.

export default async function WidgetAnalyticsHelpPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params
  const h = await headers()
  const host = h.get('x-forwarded-host') ?? h.get('host') ?? 'app.camperflow.io'
  const proto = h.get('x-forwarded-proto') ?? (host.startsWith('localhost') ? 'http' : 'https')
  const origin = `${proto}://${host}`
  return (
    <PageContainer maxWidth="1400px">
      <AnalyticsHelpSections locale={locale} origin={origin} builderHref={`/${locale}/staff/addons`} />
    </PageContainer>
  )
}
