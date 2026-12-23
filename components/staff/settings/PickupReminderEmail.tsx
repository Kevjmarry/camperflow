'use client'

import { useEffect, useMemo, useState } from 'react'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'

// Pickup reminder e-mail (migration 187), on Guest messages (moved from Notifications, 2026-12-23):
// the company's switch and how many days before pickup. Managers and admins only (the page shows
// this section to them). Sent by the daily cron /api/cron/pickup-reminders.

const helper: React.CSSProperties = { margin: 0, color: 'rgb(var(--muted))', fontSize: '14px' }
const card: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', padding: 'var(--space-4)', border: '1px solid rgb(var(--border))', borderRadius: '12px' }
const DAYS = [1, 2, 3, 4, 5, 6, 7, 10, 14]

export default function PickupReminderEmail({ companyId, onSaved }: { companyId: string; onSaved?: () => void }) {
  const t = useTranslations('staffNotifications.pickupEmail')
  const supabase = useMemo(() => createClient(), [])
  const [on, setOn] = useState(false)
  const [days, setDays] = useState(3)
  const [loaded, setLoaded] = useState(false)
  const [msg, setMsg] = useState<'saved' | 'error' | ''>('')

  useEffect(() => {
    let alive = true
    void supabase.from('company_settings').select('pickup_reminder_email, pickup_reminder_days').eq('id', companyId).maybeSingle()
      .then(({ data }) => {
        if (!alive) return
        setOn(data?.pickup_reminder_email === true)
        setDays(Number(data?.pickup_reminder_days ?? 3))
        setLoaded(true)
      })
    return () => { alive = false }
  }, [supabase, companyId])

  async function save() {
    setMsg('')
    const { data, error } = await supabase.from('company_settings')
      .update({ pickup_reminder_email: on, pickup_reminder_days: days }).eq('id', companyId).select('id')
    setMsg(error || !data?.length ? 'error' : 'saved')
    if (!error && data?.length) onSaved?.()
  }

  const options = DAYS.includes(days) ? DAYS : [...DAYS, days].sort((a, b) => a - b)

  return (
    <section id="pickup-email" style={card} data-testid="pickup-email" data-loaded={loaded ? 'true' : 'false'}>
      <h2 style={{ margin: 0, fontSize: '18px' }}>{t('title')}</h2>
      <p style={helper}>{t('help')}</p>
      <label style={{ display: 'flex', alignItems: 'flex-start', gap: 'var(--space-2)' }}>
        <input type="checkbox" data-testid="pickup-email-on" checked={on} disabled={!loaded} onChange={(e) => setOn(e.target.checked)} />
        <span>{t('switch')}</span>
      </label>
      <label style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', flexWrap: 'wrap', fontSize: 14 }}>
        <select className="input" style={{ width: 'auto' }} data-testid="pickup-email-days" value={days} disabled={!loaded || !on}
          onChange={(e) => setDays(Number(e.target.value))}>
          {options.map((d) => <option key={d} value={d}>{d}</option>)}
        </select>
        {t('daysBefore')}
      </label>
      <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
        <button type="button" className="btn btn-primary" data-testid="pickup-email-save" disabled={!loaded} onClick={save}>{t('save')}</button>
        {msg === 'saved' && <span role="status" data-testid="pickup-email-saved" style={{ color: 'rgb(var(--success))' }}>{t('saved')}</span>}
        {msg === 'error' && <span role="alert" data-testid="pickup-email-error" style={{ color: 'rgb(var(--danger))' }}>{t('error')}</span>}
      </div>
    </section>
  )
}
