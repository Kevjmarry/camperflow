'use client'

import { useState } from 'react'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { HOLD_HOURS_CHOICES, holdPhrase } from '@/lib/booking/holdTime'

// Settings audit fix 10 (2026-12-23): how long a request holds its dates (company_settings.request_hold_hours,
// migration 215) is set here on Requests, where the requests are (it was on the Add-ons widget card).
// Managers only; saves on change, scoped to the company. The parent passes the loaded value and gets the new one back.

export default function RequestHoldTime({ companyId, hours, onSaved }: { companyId: string; hours: number; onSaved: (h: number) => void }) {
  const t = useTranslations('staffRequests.hold')
  const tHold = useTranslations('holdTime')
  const [msg, setMsg] = useState('')
  const [saving, setSaving] = useState(false)

  const save = async (next: number) => {
    setMsg(''); setSaving(true)
    const { error } = await createClient().from('company_settings').update({ request_hold_hours: next }).eq('id', companyId)
    setSaving(false)
    if (error) { setMsg(t('saveFailed')); return }
    onSaved(next)
    setMsg(t('saved'))
  }

  return (
    <div id="request-hold-time" data-testid="requests-hold-time"
      style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 'var(--space-2)', marginTop: 'var(--space-3)', fontSize: 14, color: 'rgb(var(--text))' }}>
      <label htmlFor="requests-hold-hours-select" style={{ fontWeight: 600 }}>{t('label')}</label>
      <select id="requests-hold-hours-select" className="input" data-testid="requests-hold-hours" value={hours} disabled={saving}
        onChange={(e) => save(Number(e.target.value))} style={{ width: 'auto', minHeight: 36 }}>
        {HOLD_HOURS_CHOICES.map((h) => <option key={h} value={h}>{holdPhrase(tHold, h)}</option>)}
      </select>
      <span style={{ color: 'rgb(var(--muted))' }}>{t('help')}</span>
      {msg && <span role="status" data-testid="requests-hold-msg" style={{ color: 'rgb(var(--muted))' }}>{msg}</span>}
    </div>
  )
}
