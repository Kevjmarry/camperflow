'use client'

import { useEffect, useMemo, useState } from 'react'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { hint } from '@/lib/ui/hint'

// Booking widget rules (migration 176, EpicVans spec 2026-12-13), with its own Save:
// - how many months ahead guests can browse and book (1–36, default 18);
// - which minimum stay applies when a stay crosses seasons;
// - "Test your widget": a secret link valid for 24 hours; requests sent through it are marked TEST,
//   are not emailed, and can be deleted with one click in Requests.
// Managers only (company_settings RLS). Company-scoped.

export default function WidgetRulesCard({ companyId, locale, isAdmin, enabled }: { companyId: string; locale: string; isAdmin: boolean; enabled: boolean }) {
  const t = useTranslations('widgetRules')
  const tHint = useTranslations('hints')
  const supabase = useMemo(() => createClient(), [])
  const [months, setMonths] = useState('18')
  const [rule, setRule] = useState<'pickup' | 'longest'>('pickup')
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [testLink, setTestLink] = useState<string | null>(null)

  useEffect(() => {
    supabase.from('company_settings').select('widget_booking_months, min_stay_rule').eq('id', companyId).maybeSingle().then(({ data }) => {
      const s = data as { widget_booking_months?: number; min_stay_rule?: string } | null
      if (s?.widget_booking_months) setMonths(String(s.widget_booking_months))
      if (s?.min_stay_rule === 'longest') setRule('longest')
      setLoaded(true)
    })
  }, [supabase, companyId])

  const save = async () => {
    const n = Math.floor(Number(months))
    if (!(n >= 1 && n <= 36)) { setMsg({ ok: false, text: t('monthsInvalid') }); return }
    setBusy(true); setMsg(null)
    const { error } = await supabase.from('company_settings').update({ widget_booking_months: n, min_stay_rule: rule }).eq('id', companyId)
    setBusy(false)
    setMsg(error ? { ok: false, text: t('saveFailed') } : { ok: true, text: t('saved') })
  }

  const makeTestLink = async () => {
    setBusy(true); setMsg(null)
    const token = crypto.randomUUID()
    const expires = new Date(Date.now() + 24 * 3600 * 1000).toISOString()
    const { error } = await supabase.from('company_settings').update({ widget_test_token: token, widget_test_expires_at: expires }).eq('id', companyId)
    setBusy(false)
    if (error) { setMsg({ ok: false, text: t('saveFailed') }); return }
    setTestLink(`${window.location.origin}/${locale}/widget/${companyId}?test=${token}`)
  }

  const label: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 4, fontSize: 14 }
  const muted: React.CSSProperties = { fontSize: 13, color: 'rgb(var(--muted))', margin: 0 }

  return (
    <div data-testid="widget-rules" data-loaded={loaded ? 'true' : 'false'}
      style={{ border: '1px solid rgb(var(--border))', borderRadius: 'var(--radius)', padding: 'var(--space-4)', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', minWidth: 0, maxWidth: '100%', boxSizing: 'border-box' }}>
      <strong style={{ fontSize: 15 }}>{t('title')}</strong>
      <div style={{ display: 'flex', gap: 'var(--space-4)', flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <label style={label}>{t('months')}
          <input className="input" type="number" min={1} max={36} value={months} disabled={!isAdmin || busy} data-testid="widget-rules-months"
            onChange={(e) => setMonths(e.target.value)} style={{ width: 120 }} />
        </label>
        <label style={{ ...label, flex: '1 1 220px', minWidth: 0, maxWidth: '100%' }}>{t('minStay')}
          <select className="input" style={{ width: '100%', minWidth: 0, maxWidth: '100%' }} value={rule} disabled={!isAdmin || busy} data-testid="widget-rules-min-stay" onChange={(e) => setRule(e.target.value as 'pickup' | 'longest')}>
            <option value="pickup">{t('rule.pickup')}</option>
            <option value="longest">{t('rule.longest')}</option>
          </select>
        </label>
      </div>
      <p style={muted}>{t('minStayHelp')}</p>
      <p style={muted}>{t('help')}</p>
      {isAdmin && (
        <div style={{ display: 'flex', gap: 'var(--space-3)', flexWrap: 'wrap' }}>
          <button type="button" className="btn btn-primary" disabled={busy} data-testid="widget-rules-save" onClick={save}>{t('save')}</button>
          <button type="button" className="btn btn-secondary" disabled={busy || !enabled} data-testid="widget-test-link" {...hint(tHint('widgetTestLink'))} onClick={makeTestLink}>{t('testButton')}</button>
        </div>
      )}
      {testLink && (
        <div data-testid="widget-test-link-box" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <a href={testLink} target="_blank" rel="noopener noreferrer" data-testid="widget-test-link-url" style={{ wordBreak: 'break-all', color: 'rgb(var(--brand))', fontSize: 14 }}>{testLink}</a>
          <p style={muted}>{t('testHelp')}</p>
        </div>
      )}
      {msg && <p role="status" data-testid="widget-rules-msg" data-ok={msg.ok ? 'true' : 'false'}
        style={{ ...muted, color: msg.ok ? 'rgb(var(--success))' : 'rgb(var(--danger))' }}>{msg.text}</p>}
    </div>
  )
}
