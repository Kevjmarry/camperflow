'use client'

import { useEffect, useMemo, useState } from 'react'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { parseRate } from '@/lib/staff/jobPay'

// Pay per job on a Team profile (migration 240, Kevin 2026-12-31): a manager sets this person's
// price per cleaning and per mechanical job (trainees too). Rates live in staff_pay_rates, which only
// managers and the person themself can read. A counted job keeps the rate it was counted with.

export default function StaffPayRates({ profileId, companyId }: { profileId: string; companyId: string }) {
  const t = useTranslations('jobPay')
  const supabase = useMemo(() => createClient(), [])
  const [cleaning, setCleaning] = useState('')
  const [mechanical, setMechanical] = useState('')
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => {
    let off = false
    supabase.from('staff_pay_rates').select('per_cleaning, per_mechanical')
      .eq('profile_id', profileId).eq('company_id', companyId).maybeSingle()
      .then(({ data }) => {
        if (off) return
        setCleaning(data?.per_cleaning != null ? String(data.per_cleaning) : '')
        setMechanical(data?.per_mechanical != null ? String(data.per_mechanical) : '')
        setLoaded(true)
      })
    return () => { off = true }
  }, [supabase, profileId, companyId])

  const save = async () => {
    const c = parseRate(cleaning)
    const m = parseRate(mechanical)
    if (c === 'bad' || m === 'bad') { setMsg({ ok: false, text: t('badAmount') }); return }
    setBusy(true); setMsg(null)
    const { error } = await supabase.from('staff_pay_rates').upsert(
      { profile_id: profileId, company_id: companyId, per_cleaning: c, per_mechanical: m, updated_at: new Date().toISOString() },
      { onConflict: 'profile_id' })
    setBusy(false)
    setMsg(error ? { ok: false, text: t('saveFailed') } : { ok: true, text: t('ratesSaved') })
  }

  const label: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 4, fontSize: 14 }
  return (
    <div data-testid="staff-pay-rates" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
      <div style={{ fontSize: '14px', fontWeight: 500 }}>{t('ratesTitle')}</div>
      <p style={{ margin: 0, fontSize: 13, color: 'rgb(var(--muted))' }}>{t('ratesHelp')}</p>
      <div style={{ display: 'flex', gap: 'var(--space-3)', flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <label style={label}>
          {t('perCleaning')}
          <input className="input" inputMode="decimal" value={cleaning} disabled={!loaded || busy} style={{ width: 130 }}
            data-testid="staff-pay-cleaning" onChange={(e) => setCleaning(e.target.value)} />
        </label>
        <label style={label}>
          {t('perMechanical')}
          <input className="input" inputMode="decimal" value={mechanical} disabled={!loaded || busy} style={{ width: 130 }}
            data-testid="staff-pay-mechanical" onChange={(e) => setMechanical(e.target.value)} />
        </label>
        <button type="button" className="btn btn-primary" disabled={!loaded || busy} data-testid="staff-pay-save" onClick={() => void save()}>
          {t('save')}
        </button>
      </div>
      {msg && <p role="status" data-testid="staff-pay-msg" style={{ margin: 0, fontSize: 13, color: msg.ok ? 'rgb(var(--success))' : 'rgb(var(--error))' }}>{msg.text}</p>}
    </div>
  )
}
