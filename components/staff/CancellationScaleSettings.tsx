'use client'

import { useEffect, useMemo, useState } from 'react'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { cancellationLines } from '@/lib/booking/cancellation'

// Migration 193, on Pricing → Rules: the cancellation scale. Each row: cancelled D or more days
// before pickup → P % of the price is kept. The last row (0 days) covers late cancellations.
// Shown in the widget, on the guest's trip page and in contracts ({{terms.cancellation}}); staff
// see the fee and a suggested refund when cancelling. Managers save (RLS); scoped to the company.

type Row = { days: string; percent: string }
const EXAMPLE: Row[] = [{ days: '60', percent: '0' }, { days: '30', percent: '30' }, { days: '0', percent: '100' }]

export default function CancellationScaleSettings({ companyId, isAdmin }: { companyId: string; isAdmin: boolean }) {
  const t = useTranslations('cancellationScale')
  const tq = useTranslations('widget.quote')
  const supabase = useMemo(() => createClient(), [])
  const [rows, setRows] = useState<Row[]>([])
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => {
    let alive = true
    supabase.from('company_settings').select('cancellation_tiers').eq('id', companyId).maybeSingle()
      .then(({ data }) => {
        if (!alive) return
        const list = (data as { cancellation_tiers?: { days: number; percent: number }[] } | null)?.cancellation_tiers
        setRows(Array.isArray(list) ? [...list].sort((a, b) => b.days - a.days).map((x) => ({ days: String(x.days), percent: String(x.percent) })) : [])
        setLoaded(true)
      })
    return () => { alive = false }
  }, [supabase, companyId])

  const parsed = rows.filter((r) => r.days.trim() || r.percent.trim()).map((r) => ({ days: Number(r.days), percent: Number(r.percent) }))
  const valid = parsed.every((r) => Number.isInteger(r.days) && r.days >= 0 && r.days <= 365 && Number.isInteger(r.percent) && r.percent >= 0 && r.percent <= 100)
    && new Set(parsed.map((r) => r.days)).size === parsed.length && (parsed.length === 0 || parsed.some((r) => r.days === 0))

  const save = async () => {
    if (!valid) { setMsg({ ok: false, text: t('errors.rows') }); return }
    setBusy(true); setMsg(null)
    const list = [...parsed].sort((a, b) => b.days - a.days)
    const { data, error } = await supabase.from('company_settings').update({ cancellation_tiers: list }).eq('id', companyId).select('id')
    setBusy(false)
    setMsg(error || !data?.length ? { ok: false, text: t('errors.save') } : { ok: true, text: t('saved') })
  }

  const set = (i: number, patch: Partial<Row>) => { setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r))); setMsg(null) }
  const disabled = !isAdmin || busy || !loaded
  const field: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 4, fontSize: 14 }
  const preview = valid ? cancellationLines(parsed, {
    from: (days, percent) => tq('cancelFrom', { days, percent }),
    range: (from, to, percent) => tq('cancelRange', { from, to, percent }),
  }) : []

  return (
    <section id="cancellation" data-testid="cancellation-scale" data-loaded={loaded ? 'true' : 'false'}
      style={{ border: '1px solid rgb(var(--border))', borderRadius: 'var(--radius)' }}>
      <div style={{ padding: 'var(--space-5) var(--space-6)', borderBottom: '1px solid rgb(var(--border))' }}>
        <h2 style={{ fontSize: 16, fontWeight: 600, color: 'rgb(var(--text))', margin: 0 }}>{t('title')}</h2>
        <p style={{ fontSize: 14, color: 'rgb(var(--muted))', margin: 'var(--space-2) 0 0', lineHeight: 1.5 }}>{t('helper')}</p>
      </div>
      <div style={{ padding: 'var(--space-6)', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
        {rows.map((r, i) => (
          <div key={i} style={{ display: 'flex', gap: 'var(--space-3)', alignItems: 'flex-end', flexWrap: 'wrap' }} data-testid="cancel-row">
            <label style={field}>{t('days')}
              <input className="input" type="number" min={0} max={365} step={1} inputMode="numeric" value={r.days} disabled={disabled} style={{ width: 110 }}
                onChange={(e) => set(i, { days: e.target.value })} data-testid="cancel-days" />
            </label>
            <label style={field}>{t('percent')}
              <input className="input" type="number" min={0} max={100} step={1} inputMode="numeric" value={r.percent} disabled={disabled} style={{ width: 110 }}
                onChange={(e) => set(i, { percent: e.target.value })} data-testid="cancel-percent" />
            </label>
            <button type="button" className="btn btn-secondary" disabled={disabled} aria-label={t('remove')} style={{ minHeight: 44 }}
              onClick={() => { setRows((rs) => rs.filter((_, j) => j !== i)); setMsg(null) }} data-testid="cancel-remove">✕</button>
          </div>
        ))}
        {isAdmin && (
          <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
            {rows.length < 10 && (
              <button type="button" className="btn btn-secondary" disabled={disabled} data-testid="cancel-add"
                onClick={() => { setRows((rs) => [...rs, { days: '', percent: '' }]); setMsg(null) }}>{t('add')}</button>
            )}
            {rows.length === 0 && (
              <button type="button" className="btn btn-secondary" disabled={disabled} data-testid="cancel-example"
                onClick={() => { setRows(EXAMPLE); setMsg(null) }}>{t('example')}</button>
            )}
          </div>
        )}
        <p className="helper-text" style={{ margin: 0 }}>{t('help')}</p>
        {preview.length > 0 && (
          <div data-testid="cancel-preview" style={{ fontSize: 13, color: 'rgb(var(--muted))' }}>
            <strong>{t('preview')}</strong>
            {preview.map((l) => <div key={l}>{l}</div>)}
          </div>
        )}
        {isAdmin && (
          <div><button type="button" className="btn btn-primary" disabled={disabled} onClick={save} data-testid="cancel-save">{t('save')}</button></div>
        )}
        {msg && <span role="status" data-testid="cancel-msg" data-ok={msg.ok ? 'true' : 'false'}
          style={{ fontSize: 14, color: msg.ok ? 'rgb(var(--success))' : 'rgb(var(--danger))' }}>{msg.text}</span>}
      </div>
    </section>
  )
}
