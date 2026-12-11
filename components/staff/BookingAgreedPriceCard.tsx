'use client'

import { useEffect, useMemo, useState } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { formatMoney } from '@/lib/booking/pricing'
import { loadEarnings, type EarningRow } from '@/lib/finance/bookingTotal'

// Agreed price (migration 157): the price staff agreed with the guest for the whole booking.
// Shown next to what CamperFlow would otherwise count (the same rule as the contract and the
// Earnings report). Managers edit it; other staff see it. Company-scoped under RLS.

const box: React.CSSProperties = { padding: 'var(--space-4)', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }
const muted: React.CSSProperties = { fontSize: 13, color: 'rgb(var(--muted))', margin: 0 }

export default function BookingAgreedPriceCard({ companyId, bookingId, canEdit }: { companyId: string; bookingId: string; canEdit: boolean }) {
  const t = useTranslations('bookingAgreedPrice')
  const lang = useLocale()
  const supabase = useMemo(() => createClient(), [])
  const [row, setRow] = useState<EarningRow | null>(null)
  const [currency, setCurrency] = useState('EUR')
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)

  const [version, setVersion] = useState(0)

  useEffect(() => {
    let alive = true
    loadEarnings(supabase, companyId, '', '', bookingId).then((e) => {
      if (!alive) return
      const r = e.rows[0] ?? null
      setCurrency(e.currency)
      setRow(r)
      setValue(r?.source === 'agreed' && r.amount != null ? String(r.amount) : '')
    }).catch(() => { /* card stays hidden */ })
    return () => { alive = false }
  }, [supabase, companyId, bookingId, version])

  const money = (n: number) => formatMoney(n, currency, lang)

  const save = async (raw: string) => {
    setMsg(null)
    const trimmed = raw.trim().replace(',', '.')
    const n = trimmed === '' ? null : Number(trimmed)
    if (n !== null && !(Number.isFinite(n) && n >= 0 && n <= 99999999)) { setMsg({ kind: 'error', text: t('invalid') }); return }
    setBusy(true)
    const { error } = await supabase.from('bookings')
      .update({ agreed_price: n === null ? null : Math.round(n * 100) / 100 })
      .eq('id', bookingId).eq('company_id', companyId)
    setBusy(false)
    if (error) { setMsg({ kind: 'error', text: t('saveFailed') }); return }
    setMsg({ kind: 'ok', text: n === null ? t('cleared') : t('saved') })
    setVersion((v) => v + 1)
  }

  if (!row) return null // booking without dates: nothing to price

  const fallback = row.withoutAgreed
  return (
    <div className="surface" data-testid="booking-agreed-price" data-source={row.source} data-amount={row.amount ?? ''} style={box}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--space-3)', flexWrap: 'wrap', alignItems: 'baseline' }}>
        <strong>{t('title')}</strong>
        {row.amount != null && <span data-testid="agreed-price-total" style={{ fontSize: 14 }}>{money(row.amount)}</span>}
      </div>
      <p style={muted} data-testid="agreed-price-fallback">
        {fallback.amount != null
          ? t('fallback', { amount: money(fallback.amount), source: t(`sources.${fallback.source}`) })
          : t('noFallback')}
      </p>
      {canEdit ? (
        <form style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', alignItems: 'flex-end' }}
          onSubmit={(e) => { e.preventDefault(); void save(value) }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
            {t('label', { currency })}
            <input className="input" inputMode="decimal" value={value} disabled={busy} placeholder={fallback.amount != null ? String(fallback.amount) : ''}
              data-testid="agreed-price-input" onChange={(e) => setValue(e.target.value)} style={{ width: 160 }} />
          </label>
          <button type="submit" className="btn btn-primary" disabled={busy} data-testid="agreed-price-save">{t('save')}</button>
          {row.source === 'agreed' && (
            <button type="button" className="btn" disabled={busy} data-testid="agreed-price-clear" onClick={() => { setValue(''); void save('') }}>{t('clear')}</button>
          )}
        </form>
      ) : row.source === 'agreed' ? <p style={muted}>{t('setByManager')}</p> : null}
      <p style={muted}>{t('help')}</p>
      {msg && <p role={msg.kind === 'error' ? 'alert' : 'status'} data-testid="agreed-price-msg" style={{ ...muted, color: msg.kind === 'error' ? 'rgb(var(--danger))' : undefined }}>{msg.text}</p>}
    </div>
  )
}
