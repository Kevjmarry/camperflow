'use client'

import { useEffect, useMemo, useState } from 'react'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'

// Migration 193, on Pricing → Discounts: when several discounts fit a booking, either the biggest
// one wins (default, as before) or they all add up (the returning-guest one included), with an
// optional top limit in % of the rental price. Managers save (RLS); scoped to the company.

export default function DiscountStackSettings({ companyId, isAdmin }: { companyId: string; isAdmin: boolean }) {
  const t = useTranslations('discountStack')
  const supabase = useMemo(() => createClient(), [])
  const [mode, setMode] = useState<'best' | 'add'>('best')
  const [max, setMax] = useState('')
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => {
    let alive = true
    supabase.from('company_settings').select('discount_stack_mode, discount_stack_max_percent').eq('id', companyId).maybeSingle()
      .then(({ data }) => {
        if (!alive) return
        const s = data as { discount_stack_mode?: string; discount_stack_max_percent?: number | null } | null
        setMode(s?.discount_stack_mode === 'add' ? 'add' : 'best')
        setMax(s?.discount_stack_max_percent != null ? String(Number(s.discount_stack_max_percent)) : '')
        setLoaded(true)
      })
    return () => { alive = false }
  }, [supabase, companyId])

  const save = async () => {
    const m = max.trim() === '' ? null : Math.round(Number(max.replace(',', '.')) * 10) / 10
    if (m !== null && !(m >= 1 && m <= 90)) { setMsg({ ok: false, text: t('errors.max') }); return }
    setBusy(true); setMsg(null)
    const { data, error } = await supabase.from('company_settings')
      .update({ discount_stack_mode: mode, discount_stack_max_percent: mode === 'add' ? m : null })
      .eq('id', companyId).select('id')
    setBusy(false)
    setMsg(error || !data?.length ? { ok: false, text: t('errors.save') } : { ok: true, text: t('saved') })
  }

  const disabled = !isAdmin || busy || !loaded
  const radio: React.CSSProperties = { display: 'flex', alignItems: 'flex-start', gap: 'var(--space-2)', fontSize: 14, minHeight: 44 }

  return (
    <section id="discount-stack" data-testid="discount-stack" data-loaded={loaded ? 'true' : 'false'}
      style={{ border: '1px solid rgb(var(--border))', borderRadius: 'var(--radius)' }}>
      <div style={{ padding: 'var(--space-5) var(--space-6)', borderBottom: '1px solid rgb(var(--border))' }}>
        <h2 style={{ fontSize: 16, fontWeight: 600, color: 'rgb(var(--text))', margin: 0 }}>{t('title')}</h2>
        <p style={{ fontSize: 14, color: 'rgb(var(--muted))', margin: 'var(--space-2) 0 0', lineHeight: 1.5 }}>{t('helper')}</p>
      </div>
      <div style={{ padding: 'var(--space-6)', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
        <label style={radio}>
          <input type="radio" name="discount-stack" checked={mode === 'best'} disabled={disabled} data-testid="stack-best"
            onChange={() => { setMode('best'); setMsg(null) }} />
          <span>{t('best')}</span>
        </label>
        <label style={radio}>
          <input type="radio" name="discount-stack" checked={mode === 'add'} disabled={disabled} data-testid="stack-add"
            onChange={() => { setMode('add'); setMsg(null) }} />
          <span>{t('add')}</span>
        </label>
        {mode === 'add' && (
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 14 }}>{t('max')}
            <input className="input" type="number" min={1} max={90} step={0.5} value={max} placeholder="—" disabled={disabled} style={{ width: 120 }}
              onChange={(e) => { setMax(e.target.value); setMsg(null) }} data-testid="stack-max" />
            <span className="helper-text" style={{ margin: 0 }}>{t('maxHelp')}</span>
          </label>
        )}
        {isAdmin && (
          <div><button type="button" className="btn btn-secondary" disabled={disabled} onClick={save} data-testid="stack-save">{t('save')}</button></div>
        )}
        {msg && <span role="status" data-testid="stack-msg" data-ok={msg.ok ? 'true' : 'false'}
          style={{ fontSize: 14, color: msg.ok ? 'rgb(var(--success))' : 'rgb(var(--danger))' }}>{msg.text}</span>}
      </div>
    </section>
  )
}
