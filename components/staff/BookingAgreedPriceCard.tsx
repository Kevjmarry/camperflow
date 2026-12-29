'use client'

import { useEffect, useMemo, useState } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { formatMoney } from '@/lib/booking/pricing'
import { BOOKING_TOTAL_CHANGED, type EarningRow } from '@/lib/finance/bookingTotal'
import { hint } from '@/lib/ui/hint'

// Agreed price (migration 157): the price staff agreed with the guest for the whole booking.
// Shown next to what CamperFlow would otherwise count (the same rule as the contract and the
// Earnings report). Managers edit it; other staff see it. Company-scoped under RLS.
// Discount (migration 174, PR D3): a manual % or fixed discount off the rental, counted where
// CamperFlow works the total out itself; an agreed price wins, and bookings confirmed from a widget
// request use the agreed price instead (Kevin 2026-12-13).

const box: React.CSSProperties = { padding: 'var(--space-4)', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }
const muted: React.CSSProperties = { fontSize: 13, color: 'rgb(var(--muted))', margin: 0 }

export default function BookingAgreedPriceCard({ companyId, bookingId, canEdit }: { companyId: string; bookingId: string; canEdit: boolean }) {
  const t = useTranslations('bookingAgreedPrice')
  const th = useTranslations('hints')
  const lang = useLocale()
  const supabase = useMemo(() => createClient(), [])
  const [row, setRow] = useState<EarningRow | null>(null)
  const [currency, setCurrency] = useState('EUR')
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)

  const [version, setVersion] = useState(0)
  const td = useTranslations('bookingDiscount')
  const [dType, setDType] = useState<'percent' | 'amount'>('percent')
  const [dValue, setDValue] = useState('')
  const [dNote, setDNote] = useState('')
  const [dMsg, setDMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)

  useEffect(() => {
    let alive = true
    // Speed (Kevin 2026-12-25): one call; the server works the same total out (loadEarnings for this booking).
    fetch(`/api/staff/bookings/${bookingId}/price`, { cache: 'no-store' }).then(async (res) => {
      if (!res.ok) throw new Error(String(res.status))
      return (await res.json()) as { currency: string; row: EarningRow | null }
    }).then((e) => {
      if (!alive) return
      const r = e.row ?? null
      setCurrency(e.currency)
      setRow(r)
      setValue(r?.source === 'agreed' && r.amount != null ? String(r.amount) : '')
      setDType(r?.manualDiscount?.type ?? 'percent')
      setDValue(r?.manualDiscount ? String(r.manualDiscount.value) : '')
      setDNote(r?.manualDiscount?.note ?? '')
    }).catch(() => { /* card stays hidden */ })
    return () => { alive = false }
  }, [supabase, companyId, bookingId, version])

  useEffect(() => {
    const reload = () => setVersion((v) => v + 1)
    window.addEventListener(BOOKING_TOTAL_CHANGED, reload)
    return () => window.removeEventListener(BOOKING_TOTAL_CHANGED, reload)
  }, [])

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

  const saveDiscount = async (clear: boolean) => {
    setDMsg(null)
    const n = Number(dValue.trim().replace(',', '.'))
    if (!clear && (!(Number.isFinite(n) && n > 0) || (dType === 'percent' && n > 50) || n > 100000)) { setDMsg({ kind: 'error', text: td('invalid') }); return }
    setBusy(true)
    const { error } = await supabase.from('bookings')
      .update(clear
        ? { discount_type: null, discount_value: null, discount_note: null }
        : { discount_type: dType, discount_value: dType === 'percent' ? Math.round(n * 10) / 10 : Math.round(n * 100) / 100, discount_note: dNote.trim().slice(0, 200) || null })
      .eq('id', bookingId).eq('company_id', companyId)
    setBusy(false)
    if (error) { setDMsg({ kind: 'error', text: t('saveFailed') }); return }
    setDMsg({ kind: 'ok', text: clear ? td('cleared') : td('saved') })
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
          <button type="submit" className="btn btn-primary" disabled={busy} data-testid="agreed-price-save" {...hint(th('agreedSave'))}>{t('save')}</button>
          {row.source === 'agreed' && (
            <button type="button" className="btn" disabled={busy} data-testid="agreed-price-clear" {...hint(th('agreedClear'))} onClick={() => { setValue(''); void save('') }}>{t('clear')}</button>
          )}
        </form>
      ) : row.source === 'agreed' ? <p style={muted}>{t('setByManager')}</p> : null}
      <p style={muted}>{t('help')}</p>

      {(() => {
        const fromRequest = fallback.source === 'confirmed'
        const md = row.manualDiscount ?? null
        const applied = fallback.discount ?? 0
        return (
          <div data-testid="booking-discount" data-applied={applied} data-set={md ? 'true' : 'false'}
            style={{ borderTop: '1px solid rgb(var(--border))', paddingTop: 'var(--space-3)', display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
            <strong style={{ fontSize: 14 }}>{td('title')}</strong>
            {fromRequest ? (
              <p style={muted} data-testid="booking-discount-from-request">{td('fromRequest')}</p>
            ) : (
              <>
                {md && (
                  <p style={muted} data-testid="booking-discount-summary">
                    {applied > 0 ? td('applied', { amount: money(applied) }) : td('notCounted')}
                    {row.source === 'agreed' ? ` ${td('agreedWins')}` : ''}
                  </p>
                )}
                {canEdit ? (
                  <form style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', alignItems: 'flex-end' }}
                    onSubmit={(e) => { e.preventDefault(); void saveDiscount(false) }}>
                    <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
                      {td('type')}
                      <select className="input" value={dType} disabled={busy} data-testid="booking-discount-type" onChange={(e) => setDType(e.target.value as 'percent' | 'amount')}>
                        <option value="percent">%</option>
                        <option value="amount">{currency}</option>
                      </select>
                    </label>
                    <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
                      {td('value')}
                      <input className="input" inputMode="decimal" value={dValue} disabled={busy} data-testid="booking-discount-value"
                        onChange={(e) => setDValue(e.target.value)} style={{ width: 110 }} />
                    </label>
                    <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13, flex: 1, minWidth: 160 }}>
                      {td('note')}
                      <input className="input" value={dNote} maxLength={200} disabled={busy} data-testid="booking-discount-note" onChange={(e) => setDNote(e.target.value)} />
                    </label>
                    <button type="submit" className="btn btn-primary" disabled={busy} data-testid="booking-discount-save" {...hint(th('discountSave'))}>{t('save')}</button>
                    {md && (
                      <button type="button" className="btn" disabled={busy} data-testid="booking-discount-clear" {...hint(th('discountClear'))} onClick={() => void saveDiscount(true)}>{t('clear')}</button>
                    )}
                  </form>
                ) : !md ? <p style={muted}>{td('none')}</p> : null}
                <p style={muted}>{td('help')}</p>
              </>
            )}
            {dMsg && <p role={dMsg.kind === 'error' ? 'alert' : 'status'} data-testid="booking-discount-msg" data-ok={dMsg.kind === 'ok' ? 'true' : 'false'}
              style={{ ...muted, color: dMsg.kind === 'error' ? 'rgb(var(--danger))' : undefined }}>{dMsg.text}</p>}
          </div>
        )
      })()}
      {msg && <p role={msg.kind === 'error' ? 'alert' : 'status'} data-testid="agreed-price-msg" style={{ ...muted, color: msg.kind === 'error' ? 'rgb(var(--danger))' : undefined }}>{msg.text}</p>}
    </div>
  )
}
