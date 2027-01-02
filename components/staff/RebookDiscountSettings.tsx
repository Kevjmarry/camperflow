'use client'

import { useEffect, useMemo, useState } from 'react'
import { useTranslations } from 'next-intl'
import { hint } from '@/lib/ui/hint'
import { createClient } from '@/lib/supabase/client'

// Guest portal PR 6b (migration 125): the returning-guest discount on the Pricing page. Each
// company decides whether to offer it (off by default), the % off the rental price (1-50) and how
// many months after the trip it can be used (1-60). Managers save (RLS); scoped to the company.
// A change applies to new requests only.

export default function RebookDiscountSettings({ companyId, isAdmin }: { companyId: string; isAdmin: boolean }) {
  const t = useTranslations('rebookSettings')
  const th = useTranslations('hints')
  const supabase = useMemo(() => createClient(), [])
  const [enabled, setEnabled] = useState(false)
  const [percent, setPercent] = useState('10')
  const [months, setMonths] = useState('12')
  // Migration 193: loyalty tiers, "from the Nth trip: P %" (instead of the base %).
  const [tiers, setTiers] = useState<{ trips: string; percent: string }[]>([])
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => {
    let alive = true
    supabase.from('company_settings').select('rebook_discount_enabled, rebook_discount_percent, rebook_discount_months, rebook_discount_tiers').eq('id', companyId).maybeSingle()
      .then(({ data }) => {
        if (!alive) return
        const s = data as { rebook_discount_enabled?: boolean; rebook_discount_percent?: number | null; rebook_discount_months?: number; rebook_discount_tiers?: { trips: number; percent: number }[] } | null
        setEnabled(s?.rebook_discount_enabled === true)
        if (s?.rebook_discount_percent != null) setPercent(String(Number(s.rebook_discount_percent)))
        if (s?.rebook_discount_months != null) setMonths(String(s.rebook_discount_months))
        if (Array.isArray(s?.rebook_discount_tiers)) setTiers(s.rebook_discount_tiers.map((x) => ({ trips: String(x.trips), percent: String(Number(x.percent)) })))
        setLoaded(true)
      })
    return () => { alive = false }
  }, [supabase, companyId])

  const save = async () => {
    const p = Number(percent.replace(',', '.'))
    const m = Math.floor(Number(months))
    if (!(p >= 1 && p <= 50) || !(m >= 1 && m <= 60)) { setMsg({ ok: false, text: t('errors.values') }); return }
    const rows = tiers.filter((x) => x.trips.trim() || x.percent.trim())
      .map((x) => ({ trips: Number(x.trips), percent: Math.round(Number(x.percent.replace(',', '.')) * 10) / 10 }))
    if (rows.some((x) => !Number.isInteger(x.trips) || x.trips < 2 || x.trips > 100 || !(x.percent >= 1 && x.percent <= 50))
        || new Set(rows.map((x) => x.trips)).size !== rows.length) { setMsg({ ok: false, text: t('errors.tiers') }); return }
    rows.sort((a, b) => a.trips - b.trips)
    setBusy(true); setMsg(null)
    const { data, error } = await supabase.from('company_settings')
      .update({ rebook_discount_enabled: enabled, rebook_discount_percent: Math.round(p * 10) / 10, rebook_discount_months: m, rebook_discount_tiers: rows })
      .eq('id', companyId).select('id')
    setBusy(false)
    setMsg(error || !data?.length ? { ok: false, text: t('errors.save') } : { ok: true, text: t('saved') })
  }

  const disabled = !isAdmin || busy || !loaded
  const field: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 4, fontSize: 14 }

  return (
    <section id="rebook-settings" data-testid="rebook-settings" data-loaded={loaded ? 'true' : 'false'}
      style={{ border: '1px solid rgb(var(--border))', borderRadius: 'var(--radius)' }}>
      <div style={{ padding: 'var(--space-5) var(--space-6)', borderBottom: '1px solid rgb(var(--border))' }}>
        <h2 style={{ fontSize: 16, fontWeight: 600, color: 'rgb(var(--text))', margin: 0 }}>{t('title')}</h2>
        <p style={{ fontSize: 14, color: 'rgb(var(--muted))', margin: 'var(--space-2) 0 0', lineHeight: 1.5 }}>{t('helper')}</p>
      </div>
      <div style={{ padding: 'var(--space-6)', display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
        <label style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', fontSize: 14, fontWeight: 500 }}>
          <input type="checkbox" checked={enabled} disabled={disabled} onChange={(e) => { setEnabled(e.target.checked); setMsg(null) }} data-testid="rebook-enabled" />
          {t('enabled')}
        </label>
        <div style={{ display: 'flex', gap: 'var(--space-5)', flexWrap: 'wrap' }}>
          <label style={field}>{t('percent')}
            <input className="input" type="number" min={1} max={50} step={0.5} value={percent} disabled={disabled} style={{ width: 120 }}
              onChange={(e) => { setPercent(e.target.value); setMsg(null) }} data-testid="rebook-percent" />
          </label>
          <label style={field}>{t('months')}
            <input className="input" type="number" min={1} max={60} value={months} disabled={disabled} style={{ width: 120 }}
              onChange={(e) => { setMonths(e.target.value); setMsg(null) }} data-testid="rebook-months" />
          </label>
        </div>
        {/* Migration 193: loyalty tiers by the guest's trip number with the company. */}
        <div data-testid="rebook-tiers" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
          <span style={{ fontSize: 14, fontWeight: 500 }}>{t('tiers.title')}</span>
          <span className="helper-text" style={{ margin: 0 }}>{t('tiers.help')}</span>
          {tiers.map((x, i) => (
            <div key={i} style={{ display: 'flex', gap: 'var(--space-3)', alignItems: 'flex-end', flexWrap: 'wrap' }} data-testid="rebook-tier">
              <label style={field}>{t('tiers.trips')}
                <input className="input" type="number" min={2} max={100} step={1} inputMode="numeric" value={x.trips} disabled={disabled} style={{ width: 110 }}
                  onChange={(e) => { const v = e.target.value; setTiers((ts) => ts.map((y, j) => (j === i ? { ...y, trips: v } : y))); setMsg(null) }} data-testid="rebook-tier-trips" />
              </label>
              <label style={field}>{t('percent')}
                <input className="input" type="number" min={1} max={50} step={0.5} value={x.percent} disabled={disabled} style={{ width: 110 }}
                  onChange={(e) => { const v = e.target.value; setTiers((ts) => ts.map((y, j) => (j === i ? { ...y, percent: v } : y))); setMsg(null) }} data-testid="rebook-tier-percent" />
              </label>
              <button type="button" className="btn btn-secondary" disabled={disabled} aria-label={t('tiers.remove')} style={{ minHeight: 44 }}
                onClick={() => { setTiers((ts) => ts.filter((_, j) => j !== i)); setMsg(null) }} data-testid="rebook-tier-remove" {...hint(th('stRebookTierRemove'))}>✕</button>
            </div>
          ))}
          {isAdmin && tiers.length < 10 && (
            <div><button type="button" className="btn btn-secondary" disabled={disabled} data-testid="rebook-tier-add"
              onClick={() => { setTiers((ts) => [...ts, { trips: String(Math.max(2, ...ts.map((y) => Number(y.trips) || 0)) + 1), percent: '' }]); setMsg(null) }}>{t('tiers.add')}</button></div>
          )}
        </div>
        <p className="helper-text" style={{ margin: 0 }}>{t('note')}</p>
        {isAdmin && (
          <div><button type="button" className="btn btn-secondary" disabled={disabled} onClick={save} data-testid="rebook-save">{t('save')}</button></div>
        )}
        {msg && <span role="status" data-testid="rebook-msg" data-ok={msg.ok ? 'true' : 'false'}
          style={{ fontSize: 14, color: msg.ok ? 'rgb(var(--success))' : 'rgb(var(--danger))' }}>{msg.text}</span>}
      </div>
    </section>
  )
}
