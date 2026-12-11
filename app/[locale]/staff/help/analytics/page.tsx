import { headers } from 'next/headers'
import Link from 'next/link'
import { getTranslations } from 'next-intl/server'
import PageContainer from '@/components/PageContainer'

// Help: connect the booking widget to Google Analytics, Google Ads, Tag Manager or Meta (widget
// analytics step 1). Static text with the exact event names; nothing is saved.

const pre: React.CSSProperties = {
  margin: 'var(--space-2) 0 0', padding: 'var(--space-3)', background: 'rgb(var(--surface-alt, var(--surface)))', border: '1px solid rgb(var(--border))',
  borderRadius: 'var(--radius)', fontSize: 12, fontFamily: 'monospace', whiteSpace: 'pre-wrap', wordBreak: 'break-all', lineHeight: 1.6,
}
const section: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }
const text: React.CSSProperties = { margin: 0, fontSize: 14, whiteSpace: 'pre-line', lineHeight: 1.6 }

const EVENTS = ['widget_opened', 'dates_selected', 'request_sent', 'enquiry_sent'] as const

export default async function WidgetAnalyticsHelpPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params
  const t = await getTranslations({ locale, namespace: 'widgetAnalyticsHelp' })
  const h = await headers()
  const host = h.get('x-forwarded-host') ?? h.get('host') ?? 'app.camperflow.io'
  const proto = h.get('x-forwarded-proto') ?? (host.startsWith('localhost') ? 'http' : 'https')
  const origin = `${proto}://${host}`

  const dataLayerExample = [
    '{',
    '  event: "camperflow_request_sent",',
    '  camperflow_vehicle: "<vehicle id>",',
    '  camperflow_from: "2027-07-01",',
    '  camperflow_to: "2027-07-08",',
    '  camperflow_nights: 7,',
    '  camperflow_value: 1260,',
    '  camperflow_currency: "EUR"',
    '}',
  ].join('\n')
  const ownCode = [
    '<script>',
    'window.addEventListener("message", function (e) {',
    `  if (e.origin !== "${origin}" || !e.data || e.data.type !== "camperflow-widget-event") return;`,
    '  // e.data: { event, vehicleId?, from?, to?, nights?, value?, currency? }',
    '  if (e.data.event === "request_sent" && typeof fbq === "function") {',
    '    fbq("track", "Lead", { value: e.data.value, currency: e.data.currency });',
    '  }',
    '});',
    '</script>',
  ].join('\n')

  // Request source (158): the cookie banner tells widget.js once marketing consent is given.
  const consentCode = [
    '<script>',
    '  // In your cookie banner, after the visitor accepts marketing cookies:',
    '  window.CamperFlow && CamperFlow.consent ? CamperFlow.consent(true) : (window.camperflowConsent = true);',
    '</script>',
  ].join('\n')

  return (
    <PageContainer maxWidth="900px">
      <div data-testid="analytics-help" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
        <div style={section}>
          <h1 style={{ margin: 0 }}>{t('title')}</h1>
          <p style={text}>{t('intro')}</p>
          <p style={text}>
            <Link href={`/${locale}/staff/addons`} data-testid="analytics-help-builder">{t('builderLink')}</Link>
          </p>
        </div>

        <div style={section}>
          <h2 style={{ margin: 0, fontSize: 18 }}>{t('privacyTitle')}</h2>
          <p style={text}>{t('privacyText')}</p>
        </div>

        <div style={section}>
          <h2 style={{ margin: 0, fontSize: 18 }}>{t('eventsTitle')}</h2>
          <table data-testid="analytics-help-events" style={{ borderCollapse: 'collapse', fontSize: 14 }}>
            <tbody>
              {EVENTS.map((e) => (
                <tr key={e} style={{ borderTop: '1px solid rgb(var(--border))' }}>
                  <td style={{ padding: 'var(--space-2)', fontFamily: 'monospace', fontSize: 13, whiteSpace: 'nowrap', verticalAlign: 'top' }}>camperflow_{e}</td>
                  <td style={{ padding: 'var(--space-2)' }}>{t(`events.${e}`)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p style={text}>{t('valueNote')}</p>
        </div>

        <div style={section}>
          <h2 style={{ margin: 0, fontSize: 18 }}>{t('gtmTitle')}</h2>
          <p style={text}>{t('gtmSteps')}</p>
          <pre style={pre} data-testid="analytics-help-datalayer">{dataLayerExample}</pre>
        </div>

        <div style={section}>
          <h2 style={{ margin: 0, fontSize: 18 }}>{t('ga4Title')}</h2>
          <p style={text}>{t('ga4Steps')}</p>
        </div>

        <div style={section}>
          <h2 style={{ margin: 0, fontSize: 18 }}>{t('adsTitle')}</h2>
          <p style={text}>{t('adsSteps')}</p>
        </div>

        <div style={section}>
          <h2 style={{ margin: 0, fontSize: 18 }}>{t('metaTitle')}</h2>
          <p style={text}>{t('metaSteps')}</p>
        </div>

        <div style={section}>
          <h2 style={{ margin: 0, fontSize: 18 }}>{t('ownTitle')}</h2>
          <p style={text}>{t('ownText')}</p>
          <pre style={pre} data-testid="analytics-help-own-code">{ownCode}</pre>
        </div>

        <div style={section} data-testid="analytics-help-source">
          <h2 style={{ margin: 0, fontSize: 18 }}>{t('sourceTitle')}</h2>
          <p style={text}>{t('sourceText')}</p>
          <pre style={pre} data-testid="analytics-help-consent-code">{consentCode}</pre>
          <p style={text}>{t('sourceIframeText')}</p>
          <pre style={pre} data-testid="analytics-help-source-iframe">{`${origin}/${locale}/widget/<company id>?cf_gclid=<gclid>&cf_utm_source=google&cf_utm_campaign=<campaign>`}</pre>
        </div>
      </div>
    </PageContainer>
  )
}
