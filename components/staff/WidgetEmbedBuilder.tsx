'use client'

import { useState } from 'react'
import Link from 'next/link'
import WidgetAttributionSetting from './WidgetAttributionSetting'
import { useTranslations } from 'next-intl'
import { ADS_CONVERSION_RE, widgetAnalyticsSnippet, widgetDirectLink, widgetEmbedSnippet, widgetLoaderSnippet, type WidgetAnalyticsMode, type WidgetMode } from '@/lib/widget/embedSnippet'
import { parseDatePreselect } from '@/lib/widget/events'
import { hint } from '@/lib/ui/hint'

// Widget embed options: staff choose how the booking widget appears on their website (inline,
// popup button, side tab, floating button), which vehicles, language, colour and header, and get
// the code, a direct link, an email draft for their web developer and short platform guides.
// Nothing is saved: everything lives in the code / link itself.

const LANGS = ['en', 'de', 'sk', 'pl', 'cs'] as const
const MODES: WidgetMode[] = ['inline', 'popup', 'tab', 'floating']
const PLATFORMS = ['wordpress', 'wix', 'squarespace', 'html'] as const
const ANALYTICS: WidgetAnalyticsMode[] = ['none', 'datalayer', 'gtag']

type Vehicle = { id: string; name: string }

const pre: React.CSSProperties = {
  margin: 0, padding: 'var(--space-3)', background: 'rgb(var(--surface-alt, var(--surface)))', border: '1px solid rgb(var(--border))',
  borderRadius: 'var(--radius)', fontSize: 12, fontFamily: 'monospace', whiteSpace: 'pre-wrap', wordBreak: 'break-all', lineHeight: 1.6,
}
const row: React.CSSProperties = { display: 'flex', gap: 'var(--space-3)', flexWrap: 'wrap', alignItems: 'center' }
const small: React.CSSProperties = { fontSize: 12, padding: 'var(--space-1) var(--space-3)' }

export default function WidgetEmbedBuilder({ origin, companyId, uiLocale, vehicles, brandColor, enabled, webmaster }: {
  origin: string; companyId: string; uiLocale: string; vehicles: Vehicle[]; brandColor: string | null; enabled: boolean
  /** Webmaster page (159): the help link stays on that page; the source switch uses the link's token. */
  webmaster?: { token: string; attributionOn: boolean; helpHref: string }
}) {
  const t = useTranslations('widgetEmbed')
  const tHint = useTranslations('hints')
  const [mode, setMode] = useState<WidgetMode>('inline')
  const [lang, setLang] = useState<string>((LANGS as readonly string[]).includes(uiLocale) ? uiLocale : 'en')
  const [picked, setPicked] = useState<string[]>([])
  const [customColor, setCustomColor] = useState(false)
  const [color, setColor] = useState(brandColor && /^#[0-9a-f]{6}$/i.test(brandColor) ? brandColor : '#368f8b')
  const [hideHeader, setHideHeader] = useState(false)
  const [label, setLabel] = useState('')
  const [position, setPosition] = useState<'right' | 'left'>('right')
  const [copied, setCopied] = useState<string | null>(null)
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [analyticsMode, setAnalyticsMode] = useState<WidgetAnalyticsMode>('none')
  const [adsConversion, setAdsConversion] = useState('')
  const adsInvalid = !!adsConversion.trim() && !ADS_CONVERSION_RE.test(adsConversion.trim())

  const opts = {
    companyId, locale: lang, mode, vehicleIds: picked, hideHeader, label, position,
    analytics: analyticsMode, adsConversion,
    // Buttons need a colour in the loader; the widget itself keeps the brand colour unless changed.
    color: customColor ? color : mode === 'inline' ? null : brandColor,
  }
  const code = widgetLoaderSnippet(origin, opts)
  // Optional dates for the direct link only (e.g. a link sent to a guest); ignored unless valid.
  const dates = from || to ? parseDatePreselect(from, to) : null
  const datesInvalid = !!(from && to) && !dates
  const baseLink = widgetDirectLink(origin, { ...opts, color: customColor ? color : null })
  const link = widgetDirectLink(origin, { ...opts, color: customColor ? color : null, dates })
  const iframeCode = widgetEmbedSnippet(origin, lang, companyId).replace(`/${lang}/widget/${companyId}"`, `${baseLink.slice(origin.length)}"`)
  const analytics = widgetAnalyticsSnippet(origin)
  const mailto = `mailto:?subject=${encodeURIComponent(t('emailSubject'))}&body=${encodeURIComponent(`${t('emailBody', { code })}\n\n${t('emailAnalytics', { snippet: analytics })}`)}`

  const copy = (key: string, text: string) => {
    void navigator.clipboard?.writeText(text)
    setCopied(key)
    setTimeout(() => setCopied((c) => (c === key ? null : c)), 2000)
  }
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]))

  return (
    <div data-testid="widget-embed-builder" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)', opacity: enabled ? 1 : 0.5 }}>
      <div>
        <span className="label" style={{ display: 'block', marginBottom: 'var(--space-2)' }}>{t('modeLabel')}</span>
        <div style={row}>
          {MODES.map((m) => (
            <label key={m} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 14 }}>
              <input type="radio" name="widget-embed-mode" value={m} checked={mode === m} disabled={!enabled}
                data-testid={`embed-mode-${m}`} onChange={() => setMode(m)} />
              {t(`modes.${m}`)}
            </label>
          ))}
        </div>
        <p className="helper-text" style={{ margin: 'var(--space-1) 0 0' }}>{t(`modeHelp.${mode}`)}</p>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(200px, 100%), 1fr))', gap: 'var(--space-3)' }}>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
          {t('language')}
          <select className="input" value={lang} disabled={!enabled} data-testid="embed-lang" onChange={(e) => setLang(e.target.value)}>
            {LANGS.map((l) => <option key={l} value={l}>{l.toUpperCase()}</option>)}
          </select>
        </label>
        {mode !== 'inline' && (
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
            {t('buttonText')}
            <input className="input" value={label} maxLength={60} disabled={!enabled} placeholder={t('buttonTextPlaceholder')}
              data-testid="embed-label" onChange={(e) => setLabel(e.target.value)} />
          </label>
        )}
        {(mode === 'tab' || mode === 'floating') && (
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
            {t('position')}
            <select className="input" value={position} disabled={!enabled} data-testid="embed-position" onChange={(e) => setPosition(e.target.value as 'right' | 'left')}>
              <option value="right">{t('positions.right')}</option>
              <option value="left">{t('positions.left')}</option>
            </select>
          </label>
        )}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <input type="checkbox" checked={customColor} disabled={!enabled} data-testid="embed-custom-color" onChange={(e) => setCustomColor(e.target.checked)} />
            {t('customColor')}
          </label>
          {customColor && (
            <input type="color" value={color} disabled={!enabled} data-testid="embed-color" onChange={(e) => setColor(e.target.value)}
              style={{ width: 64, height: 32, padding: 0, border: '1px solid rgb(var(--border))', borderRadius: 4 }} />
          )}
        </div>
        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
          <input type="checkbox" checked={hideHeader} disabled={!enabled} data-testid="embed-hide-header" onChange={(e) => setHideHeader(e.target.checked)} />
          {t('hideHeader')}
        </label>
      </div>

      {vehicles.length > 1 && (
        <div>
          <span className="label" style={{ display: 'block', marginBottom: 'var(--space-1)' }}>{t('vehicles')}</span>
          <p className="helper-text" style={{ margin: '0 0 var(--space-2)' }}>{t('vehiclesHelp')}</p>
          <div style={row}>
            {vehicles.map((v) => (
              <label key={v.id} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 14 }}>
                <input type="checkbox" checked={picked.includes(v.id)} disabled={!enabled} data-testid={`embed-vehicle-${v.id}`} onChange={() => toggle(v.id)} />
                {v.name}
              </label>
            ))}
          </div>
        </div>
      )}

      <div data-testid="embed-analytics">
        <span className="label" style={{ display: 'block', marginBottom: 'var(--space-1)' }}>{t('analyticsTitle')}</span>
        <p className="helper-text" style={{ margin: '0 0 var(--space-2)' }}>{t('analyticsHelp')}</p>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(220px, 100%), 1fr))', gap: 'var(--space-3)' }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
            {t('analyticsMode')}
            <select className="input" value={analyticsMode} disabled={!enabled} data-testid="embed-analytics-mode"
              onChange={(e) => setAnalyticsMode(e.target.value as WidgetAnalyticsMode)}>
              {ANALYTICS.map((a) => <option key={a} value={a}>{t(`analyticsModes.${a}`)}</option>)}
            </select>
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
            {t('adsConversion')}
            <input className="input" value={adsConversion} maxLength={130} disabled={!enabled} placeholder="AW-123456789/AbC-dEf"
              data-testid="embed-ads-conversion" onChange={(e) => setAdsConversion(e.target.value)} />
          </label>
        </div>
        {adsInvalid && <p role="alert" data-testid="embed-ads-invalid" style={{ margin: 'var(--space-1) 0 0', fontSize: 13, color: 'rgb(var(--danger))' }}>{t('adsInvalid')}</p>}
        <p className="helper-text" style={{ margin: 'var(--space-1) 0 0' }}>
          {t('analyticsConsent')}{' '}
          <Link href={webmaster ? webmaster.helpHref : `/${uiLocale}/staff/help/analytics`} data-testid="embed-analytics-help">{t('analyticsHelpLink')}</Link>
        </p>
        <WidgetAttributionSetting companyId={companyId} enabled={enabled} webmaster={webmaster} />
      </div>

      <div>
        <span className="label" style={{ display: 'block', marginBottom: 'var(--space-1)' }}>{t('codeLabel')}</span>
        <p className="helper-text" style={{ margin: '0 0 var(--space-2)' }}>{t('codeHelp')}</p>
        <pre style={pre} data-testid="embed-code">{code}</pre>
        {enabled && (
          <div style={{ ...row, marginTop: 'var(--space-2)' }}>
            <button type="button" className="btn" style={small} data-testid="embed-copy-code" {...hint(tHint('embedCopyCode'))} onClick={() => copy('code', code)}>
              {copied === 'code' ? t('copied') : t('copy')}
            </button>
            <a className="btn" style={small} href={mailto} data-testid="embed-email" {...hint(tHint('stEmbedEmailDev'))}>{t('emailDeveloper')}</a>
          </div>
        )}
      </div>

      <div>
        <span className="label" style={{ display: 'block', marginBottom: 'var(--space-1)' }}>{t('linkLabel')}</span>
        <p className="helper-text" style={{ margin: '0 0 var(--space-2)' }}>{t('linkHelp')}</p>
        <div style={{ ...row, marginBottom: 'var(--space-2)' }}>
          <label style={{ fontSize: 13, display: 'flex', flexDirection: 'column', gap: 2 }}>
            {t('datesFrom')}
            <input type="date" className="input" value={from} disabled={!enabled} data-testid="embed-from" data-date-range="embed" onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label style={{ fontSize: 13, display: 'flex', flexDirection: 'column', gap: 2 }}>
            {t('datesTo')}
            <input type="date" className="input" value={to} min={from || undefined} disabled={!enabled} data-testid="embed-to" data-date-range="embed" onChange={(e) => setTo(e.target.value)} />
          </label>
          <span className="helper-text" style={{ flex: '1 1 200px' }}>{t('datesHelp')}</span>
        </div>
        {datesInvalid && <p role="alert" data-testid="embed-dates-invalid" style={{ margin: '0 0 var(--space-2)', fontSize: 13, color: 'rgb(var(--danger))' }}>{t('datesInvalid')}</p>}
        <div style={row}>
          <input className="input" readOnly value={link} data-testid="embed-link" style={{ flex: '1 1 320px', fontSize: 12, fontFamily: 'monospace' }}
            onFocus={(e) => e.target.select()} />
          {enabled && (
            <>
              <button type="button" className="btn" style={small} data-testid="embed-copy-link" {...hint(tHint('embedCopyLink'))} onClick={() => copy('link', link)}>
                {copied === 'link' ? t('copied') : t('copy')}
              </button>
              <a className="btn" style={small} href={link} target="_blank" rel="noopener noreferrer" data-testid="embed-open-link" {...hint(tHint('stEmbedOpenLink'))}>{t('open')}</a>
            </>
          )}
        </div>
      </div>

      <details>
        <summary style={{ cursor: 'pointer', fontSize: 14 }}>{t('guidesTitle')}</summary>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', marginTop: 'var(--space-2)' }} data-testid="embed-guides">
          {PLATFORMS.map((p) => (
            <div key={p}>
              <strong style={{ fontSize: 14 }}>{t(`guides.${p}.title`)}</strong>
              <p style={{ margin: '4px 0 0', fontSize: 13, whiteSpace: 'pre-line', color: 'rgb(var(--text))' }}>{t(`guides.${p}.steps`)}</p>
            </div>
          ))}
          {mode === 'inline' && (
            <div>
              <strong style={{ fontSize: 14 }}>{t('iframeTitle')}</strong>
              <p className="helper-text" style={{ margin: '4px 0' }}>{t('iframeHelp')}</p>
              <pre style={pre} data-testid="embed-iframe-code">{iframeCode}</pre>
            </div>
          )}
        </div>
      </details>

      <details data-testid="embed-developer">
        <summary style={{ cursor: 'pointer', fontSize: 14 }}>{t('devTitle')}</summary>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', marginTop: 'var(--space-2)' }}>
          <div>
            <strong style={{ fontSize: 14 }}>{t('devDatesTitle')}</strong>
            <p style={{ margin: '4px 0', fontSize: 13 }}>{t('devDatesHelp')}</p>
            <pre style={pre} data-testid="embed-dev-dates-example">{`${baseLink}${baseLink.includes('?') ? '&' : '?'}from=2027-07-01&to=2027-07-08`}</pre>
          </div>
          <div>
            <strong style={{ fontSize: 14 }}>{t('devAnalyticsTitle')}</strong>
            <p style={{ margin: '4px 0', fontSize: 13, whiteSpace: 'pre-line' }}>{t('devAnalyticsHelp')}</p>
            <pre style={pre} data-testid="embed-analytics-code">{analytics}</pre>
            {enabled && (
              <button type="button" className="btn" style={{ ...small, marginTop: 'var(--space-2)' }} data-testid="embed-copy-analytics" {...hint(tHint('embedCopyAnalytics'))} onClick={() => copy('analytics', analytics)}>
                {copied === 'analytics' ? t('copied') : t('copy')}
              </button>
            )}
          </div>
        </div>
      </details>
    </div>
  )
}
