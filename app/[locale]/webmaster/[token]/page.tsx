export const dynamic = 'force-dynamic'

import type { Metadata } from 'next'
import { headers } from 'next/headers'
import { getTranslations } from 'next-intl/server'
import { createClient } from '@/lib/supabase/server'
import PageContainer from '@/components/PageContainer'
import WidgetEmbedBuilder from '@/components/staff/WidgetEmbedBuilder'
import AnalyticsHelpSections, { type HelpPart } from '@/components/help/AnalyticsHelpSections'

// Webmaster page (159): opened from a manager's secret link, no login. Shows only the website
// setup for one company: embed code builder, analytics options, cookie-banner line and the
// source-tracking switch. Everything comes from get_webmaster_setup(token), which returns nothing
// for an unknown, expired or cancelled link.

export const metadata: Metadata = { robots: { index: false, follow: false }, referrer: 'no-referrer' }

type Setup = {
  company_id: string; company_name: string; brand_color: string | null; widget_enabled: boolean
  attribution_enabled: boolean; expires_at: string; vehicles: { id: string; name: string }[]
}

const muted: React.CSSProperties = { fontSize: 14, color: 'rgb(var(--muted))', margin: 0, lineHeight: 1.6 }

export default async function WebmasterPage({ params, searchParams }: {
  params: Promise<{ locale: string; token: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const { locale, token } = await params
  // ?for=site (whoever edits the website) | ?for=ads (ads / analytics person) | none = both.
  const forParam = (await searchParams).for
  const part: HelpPart = forParam === 'site' ? 'site' : forParam === 'ads' ? 'ads' : 'all'
  const site = part !== 'ads'
  const ads = part !== 'site'
  const t = await getTranslations({ locale, namespace: 'webmasterPage' })
  const supabase = await createClient()
  const { data } = /^[0-9a-f]{64}$/.test(token)
    ? await supabase.rpc('get_webmaster_setup', { p_token: token })
    : { data: null }
  const setup = data as Setup | null

  if (!setup) {
    return (
      <PageContainer maxWidth="700px">
        <div className="surface page-surface" data-testid="webmaster-invalid" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
          <h1 style={{ margin: 0 }}>{t('invalidTitle')}</h1>
          <p style={muted}>{t('invalidText')}</p>
        </div>
      </PageContainer>
    )
  }

  const h = await headers()
  const host = h.get('x-forwarded-host') ?? h.get('host') ?? 'app.camperflow.io'
  const proto = h.get('x-forwarded-proto') ?? (host.startsWith('localhost') ? 'http' : 'https')
  const origin = `${proto}://${host}`
  const expires = new Date(setup.expires_at).toLocaleDateString(locale, { day: 'numeric', month: 'long', year: 'numeric' })

  return (
    <PageContainer maxWidth="900px">
      <div data-testid="webmaster-page" data-company={setup.company_id} data-part={part} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
        <div className="surface page-surface" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
          <h1 style={{ margin: 0 }} data-testid="webmaster-title">{t('title', { company: setup.company_name })}</h1>
          <p style={muted}>{t('intro', { company: setup.company_name })}</p>
          {part !== 'all' && <p style={muted} data-testid="webmaster-part-note">{t(part === 'site' ? 'partSite' : 'partAds')}</p>}
          <ol data-testid="webmaster-steps" style={{ margin: 0, paddingLeft: 20, fontSize: 14, lineHeight: 1.7 }}>
            {site && <li>{t('step1')}</li>}
            {site && <li>{t('step2')}</li>}
            {ads && <li>{t('stepAds1')}</li>}
            {ads && <li>{t('stepAds2')}</li>}
            <li>{t('step3')}</li>
          </ol>
          <p style={muted} data-testid="webmaster-expires">{t('expires', { date: expires })}</p>
          {site && !setup.widget_enabled && (
            <p role="alert" data-testid="webmaster-widget-off" style={{ ...muted, color: 'rgb(var(--danger))' }}>{t('widgetOff', { company: setup.company_name })}</p>
          )}
        </div>

        {site && <div className="surface page-surface" id="embed">
          <WidgetEmbedBuilder
            origin={origin}
            companyId={setup.company_id}
            uiLocale={locale}
            vehicles={setup.vehicles}
            brandColor={setup.brand_color}
            enabled={setup.widget_enabled}
            webmaster={{ token, attributionOn: setup.attribution_enabled, helpHref: '#analytics-help' }}
          />
        </div>}

        {ads && (
          <div className="surface page-surface" data-testid="webmaster-ads-export" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
            <h2 style={{ margin: 0, fontSize: 18 }}>{t('exportTitle')}</h2>
            <p style={{ ...muted, color: 'rgb(var(--text))', whiteSpace: 'pre-line' }}>{t('exportText', { company: setup.company_name })}</p>
          </div>
        )}

        <div className="surface page-surface" id="analytics-help">
          <AnalyticsHelpSections locale={locale} origin={origin} builderHref="#embed" companyId={setup.company_id} part={part} />
        </div>
      </div>
    </PageContainer>
  )
}
