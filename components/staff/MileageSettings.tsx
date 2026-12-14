'use client'

import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'

// Guest portal PR 2 (migration 120): km included per rental day and the price per extra km, shown
// to guests on their trip page. Empty = not shown. Managers edit; scoped to the company.

export default function MileageSettings({ companyId, currency, isAdmin, bare }: {
  companyId: string; currency: string; isAdmin: boolean
  /** Inside another box (Pricing → Extras & fees → Deposit and km): no frame, a small heading. */
  bare?: boolean
}) {
  const t = useTranslations('staffPricing.mileage')
  const supabase = useMemo(() => createClient(), [])
  const [kmPerDay, setKmPerDay] = useState('')
  const [extraPrice, setExtraPrice] = useState('')
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => {
    let alive = true
    supabase.from('company_settings').select('mileage_km_per_day, mileage_extra_km_price').eq('id', companyId).maybeSingle()
      .then(({ data }) => {
        if (!alive) return
        const d = data as { mileage_km_per_day: number | null; mileage_extra_km_price: number | null } | null
        setKmPerDay(d?.mileage_km_per_day == null ? '' : String(d.mileage_km_per_day))
        setExtraPrice(d?.mileage_extra_km_price == null ? '' : String(d.mileage_extra_km_price))
        setLoaded(true)
      })
    return () => { alive = false }
  }, [supabase, companyId])

  const save = async (e: FormEvent) => {
    e.preventDefault()
    const km = kmPerDay.trim() === '' ? null : Number(kmPerDay)
    const price = extraPrice.trim() === '' ? null : Number(extraPrice.replace(',', '.'))
    if ((km !== null && !(Number.isInteger(km) && km >= 1 && km <= 5000)) || (price !== null && !(price >= 0 && price <= 1000))) {
      setMsg({ ok: false, text: t('invalid') }); return
    }
    setBusy(true); setMsg(null)
    const { error } = await supabase.from('company_settings')
      .update({ mileage_km_per_day: km, mileage_extra_km_price: price }).eq('id', companyId)
    setBusy(false)
    setMsg(error ? { ok: false, text: t('saveFailed') } : { ok: true, text: t('saved') })
  }

  const disabled = !isAdmin || busy || !loaded
  const field: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 4, fontSize: 14 }

  return (
    <section style={bare ? undefined : { border: '1px solid rgb(var(--border))', borderRadius: 'var(--radius)' }} data-testid="mileage-settings" data-loaded={loaded ? 'true' : 'false'}>
      <div style={bare ? undefined : { padding: 'var(--space-5) var(--space-6)', borderBottom: '1px solid rgb(var(--border))' }}>
        {bare
          ? <h3 style={{ fontSize: '15px', fontWeight: 600, color: 'rgb(var(--text))', margin: 0 }}>{t('title')}</h3>
          : <h2 style={{ fontSize: '16px', fontWeight: 600, color: 'rgb(var(--text))', margin: 0 }}>{t('title')}</h2>}
        <p style={{ fontSize: bare ? '13px' : '14px', color: 'rgb(var(--muted))', margin: 'var(--space-2) 0 0', lineHeight: 1.5 }}>{t('helper')}</p>
      </div>
      <form onSubmit={save} style={{ padding: bare ? 'var(--space-3) 0 0' : 'var(--space-6)', display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
        <div style={{ display: 'flex', gap: 'var(--space-5)', flexWrap: 'wrap' }}>
          <label style={field}>{t('kmPerDay')}
            <input type="number" min={1} max={5000} step={1} inputMode="numeric" className="input" data-testid="mileage-km-per-day"
              value={kmPerDay} placeholder={t('unlimited')} disabled={disabled} onChange={(e) => setKmPerDay(e.target.value)} style={{ width: 160 }} />
          </label>
          <label style={field}>{t('extraPrice', { currency })}
            <input type="number" min={0} max={1000} step={0.01} inputMode="decimal" className="input" data-testid="mileage-extra-price"
              value={extraPrice} placeholder={t('notShown')} disabled={disabled} onChange={(e) => setExtraPrice(e.target.value)} style={{ width: 160 }} />
          </label>
        </div>
        {isAdmin && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', flexWrap: 'wrap' }}>
            <button type="submit" className="btn btn-primary" disabled={disabled} data-testid="mileage-save">{t('save')}</button>
            {msg && <span role="status" data-testid="mileage-msg" data-ok={msg.ok ? 'true' : 'false'}
              style={{ fontSize: 14, color: msg.ok ? 'rgb(var(--success))' : 'rgb(var(--danger))' }}>{msg.text}</span>}
          </div>
        )}
      </form>
    </section>
  )
}
