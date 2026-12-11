import Link from 'next/link'
import { getTranslations } from 'next-intl/server'

// Widget analytics help (steps 1–2), shared by the staff help page and the webmaster page (159).
// Static text with the exact event names; nothing is saved.

const pre: React.CSSProperties = {
  margin: 'var(--space-2) 0 0', padding: 'var(--space-3)', background: 'rgb(var(--surface-alt, var(--surface)))', border: '1px solid rgb(var(--border))',
  borderRadius: 'var(--radius)', fontSize: 12, fontFamily: 'monospace', whiteSpace: 'pre-wrap', wordBreak: 'break-all', lineHeight: 1.6,
}
const section: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }
const text: React.CSSProperties = { margin: 0, fontSize: 14, whiteSpace: 'pre-line', lineHeight: 1.6 }

const EVENTS = ['widget_opened', 'dates_selected', 'request_sent', 'enquiry_sent'] as const

/** part: 'site' = what goes on the website (own code, cookie line, iframe); 'ads' = what is set up
 *  in Tag Manager / Analytics / Ads (events, steps); 'all' = everything (staff help page). */
export type HelpPart = 'all' | 'site' | 'ads'

export default async function AnalyticsHelpSections({ locale, origin, builderHref, companyId, part = 'all' }: {
  locale: string; origin: string; builderHref: string; companyId?: string; part?: HelpPart
}) {
  const site = part !== 'ads'
  const ads = part !== 'site'
  const t = await getTranslations({ locale, namespace: 'widgetAnalyticsHelp' })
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
    <div data-testid="analytics-help" data-part={part} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
      <div style={section}>
        <h1 style={{ margin: 0 }}>{t('title')}</h1>
        <p style={text}>{t('intro')}</p>
        {site && (
          <p style={text}>
            <Link href={builderHref} data-testid="analytics-help-builder">{t('builderLink')}</Link>
          </p>
        )}
      </div>

      <div style={section}>
        <h2 style={{ margin: 0, fontSize: 18 }}>{t('privacyTitle')}</h2>
        <p style={text}>{t('privacyText')}</p>
      </div>

      {ads && (<>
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
      </>)}

      {site && (<>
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
        <pre style={pre} data-testid="analytics-help-source-iframe">{`${origin}/${locale}/widget/${companyId ?? '<company id>'}?cf_gclid=<gclid>&cf_utm_source=google&cf_utm_campaign=<campaign>`}</pre>
      </div>
      </>)}
    </div>
  )
}
