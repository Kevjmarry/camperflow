'use client'

import { useEffect, useMemo, useState } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { cancellationTexts, type CancellationTier } from '@/lib/booking/cancellation'
import { formatMoney } from '@/lib/booking/pricing'
import { hint } from '@/lib/ui/hint'

// Migration 193, on Pricing → Rules: the cancellation scale. Each row: cancelled D or more days
// before pickup → P % of the price is kept, or a fixed amount (migration 199). The last row
// (0 days) covers late cancellations. "Fees and packages refunded in full" puts rental_only on the
// % rows: the % is then of the price without fees and packages.
// Shown in the widget, on the guest's trip page and in contracts ({{terms.cancellation}}); staff
// see the fee and a suggested refund when cancelling. Managers save (RLS); scoped to the company.

type Row = { days: string; kind: 'percent' | 'amount'; percent: string; amount: string }
const row = (days: string, percent: string): Row => ({ days, kind: 'percent', percent, amount: '' })
const EXAMPLE: Row[] = [row('60', '0'), row('30', '30'), row('0', '100')]

export default function CancellationScaleSettings({ companyId, isAdmin }: { companyId: string; isAdmin: boolean }) {
  const t = useTranslations('cancellationScale')
  const tHint = useTranslations('hints')
  const tq = useTranslations('widget.quote')
  const locale = useLocale()
  const supabase = useMemo(() => createClient(), [])
  const [rows, setRows] = useState<Row[]>([])
  const [rentalOnly, setRentalOnly] = useState(false)
  const [currency, setCurrency] = useState('EUR')
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => {
    let alive = true
    supabase.from('company_settings').select('cancellation_tiers, booking_currency').eq('id', companyId).maybeSingle()
      .then(({ data }) => {
        if (!alive) return
        const d = data as { cancellation_tiers?: CancellationTier[]; booking_currency?: string | null } | null
        const list = Array.isArray(d?.cancellation_tiers) ? d!.cancellation_tiers : []
        setRows([...list].sort((a, b) => b.days - a.days).map((x) => x.amount != null
          ? { days: String(x.days), kind: 'amount', percent: '', amount: String(x.amount) }
          : row(String(x.days), String(x.percent ?? ''))))
        setRentalOnly(list.some((x) => x.rental_only === true))
        if (d?.booking_currency) setCurrency(d.booking_currency)
        setLoaded(true)
      })
    return () => { alive = false }
  }, [supabase, companyId])

  const parsed: CancellationTier[] = rows
    .filter((r) => r.days.trim() || (r.kind === 'percent' ? r.percent : r.amount).trim())
    .map((r) => r.kind === 'amount'
      ? { days: Number(r.days), amount: Number(r.amount.replace(',', '.')) }
      : { days: Number(r.days), percent: Number(r.percent), ...(rentalOnly ? { rental_only: true } : {}) })
  const valid = parsed.every((r) => Number.isInteger(r.days) && r.days >= 0 && r.days <= 365 && (r.amount != null
      ? Number.isFinite(r.amount) && r.amount >= 0 && r.amount <= 100000 && Math.abs(Math.round(r.amount * 100) - r.amount * 100) < 1e-6
      : Number.isInteger(r.percent) && r.percent! >= 0 && r.percent! <= 100))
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
  const preview = valid ? cancellationTexts(parsed, (k, v) => tq(k, v), (n) => formatMoney(n, currency, locale)) : []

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
            <label style={field}>{t('kind')}
              <select className="input" value={r.kind} disabled={disabled} style={{ width: 170 }} data-testid="cancel-kind"
                onChange={(e) => set(i, { kind: e.target.value === 'amount' ? 'amount' : 'percent' })}>
                <option value="percent">{t('kindPercent')}</option>
                <option value="amount">{t('kindAmount')}</option>
              </select>
            </label>
            {r.kind === 'percent' ? (
              <label style={field}>{t('percent')}
                <input className="input" type="number" min={0} max={100} step={1} inputMode="numeric" value={r.percent} disabled={disabled} style={{ width: 110 }}
                  onChange={(e) => set(i, { percent: e.target.value })} data-testid="cancel-percent" />
              </label>
            ) : (
              <label style={field}>{t('amount', { currency })}
                <input className="input" type="number" min={0} step={0.01} inputMode="decimal" value={r.amount} disabled={disabled} style={{ width: 110 }}
                  onChange={(e) => set(i, { amount: e.target.value })} data-testid="cancel-amount" />
              </label>
            )}
            <button type="button" className="btn btn-secondary" disabled={disabled} aria-label={t('remove')} style={{ minHeight: 44 }}
              onClick={() => { setRows((rs) => rs.filter((_, j) => j !== i)); setMsg(null) }} data-testid="cancel-remove" {...hint(tHint('stCancelRowRemove'))}>✕</button>
          </div>
        ))}
        {isAdmin && (
          <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
            {rows.length < 10 && (
              <button type="button" className="btn btn-secondary" disabled={disabled} data-testid="cancel-add"
                onClick={() => { setRows((rs) => [...rs, row('', '')]); setMsg(null) }}>{t('add')}</button>
            )}
            {rows.length === 0 && (
              <button type="button" className="btn btn-secondary" disabled={disabled} data-testid="cancel-example" {...hint(tHint('cancellationExample'))}
                onClick={() => { setRows(EXAMPLE); setMsg(null) }}>{t('example')}</button>
            )}
          </div>
        )}
        {rows.some((r) => r.kind === 'percent') && (
          <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, fontSize: 14 }}>
            <input type="checkbox" checked={rentalOnly} disabled={disabled} data-testid="cancel-rental-only" style={{ marginTop: 3 }}
              onChange={(e) => { setRentalOnly(e.target.checked); setMsg(null) }} />
            {t('rentalOnly')}
          </label>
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
