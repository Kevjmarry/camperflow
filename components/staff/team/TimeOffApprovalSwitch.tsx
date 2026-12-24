'use client'

import { useEffect, useMemo, useState } from 'react'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'

// Settings audit fix 9 (2026-12-23): "Staff time off needs approval" is a company rule, so it is set
// on the Team page (it was on everyone's own My availability page). Managers only; saves on change,
// scoped to the company (company_settings.staff_time_off_approval, migration 177).

export default function TimeOffApprovalSwitch({ companyId }: { companyId: string }) {
  const t = useTranslations('staffAvailability.team')
  const supabase = useMemo(() => createClient(), [])
  const [on, setOn] = useState<boolean | null>(null)
  const [msg, setMsg] = useState('')

  useEffect(() => {
    let alive = true
    void supabase.from('company_settings').select('staff_time_off_approval').eq('id', companyId).maybeSingle()
      .then(({ data }) => { if (alive) setOn(!!(data as { staff_time_off_approval?: boolean } | null)?.staff_time_off_approval) })
    return () => { alive = false }
  }, [supabase, companyId])

  const save = async (next: boolean) => {
    setMsg('')
    setOn(next) // show the change at once; put it back if the save fails
    const { error } = await supabase.from('company_settings').update({ staff_time_off_approval: next }).eq('id', companyId)
    if (error) { setOn(!next); setMsg(t('saveFailed')); return }
    setMsg(t('saved'))
  }

  return (
    <section id="time-off-approval" data-testid="team-time-off-approval" data-loaded={on === null ? 'false' : 'true'}
      style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', padding: 'var(--space-4)', border: '1px solid rgb(var(--border))', borderRadius: '12px' }}>
      <label style={{ display: 'flex', alignItems: 'flex-start', gap: 'var(--space-2)', fontSize: 14, cursor: 'pointer' }}>
        <input type="checkbox" data-testid="team-time-off-approval-on" checked={on === true} disabled={on === null}
          onChange={(e) => save(e.target.checked)} style={{ marginTop: 3 }} />
        <span><strong>{t('approval')}</strong><br /><span style={{ color: 'rgb(var(--muted))' }}>{t('approvalHelp')}</span></span>
      </label>
      {msg && <p role="status" data-testid="team-time-off-approval-msg" style={{ margin: 0, color: 'rgb(var(--muted))', fontSize: 14 }}>{msg}</p>}
    </section>
  )
}
