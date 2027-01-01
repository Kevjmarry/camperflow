'use client'

import { useEffect, useMemo, useState } from 'react'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import type { JobMode } from './JobBoard'

// "How jobs are given out" (244). Cowork staff plan (Kevin 2027-01-01): settings live off the work
// pages, so this moved from the Jobs page to the Team page, next to the time-off rule.
const MODES: JobMode[] = ['assign', 'first_come', 'earliest']
const muted: React.CSSProperties = { margin: 0, color: 'rgb(var(--muted))', fontSize: 13 }

export default function JobModeSetting({ companyId }: { companyId: string }) {
  const t = useTranslations('staffJobs')
  const supabase = useMemo(() => createClient(), [])
  const [mode, setMode] = useState<JobMode | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => {
    let off = false
    supabase.from('company_settings').select('job_mode').eq('id', companyId).maybeSingle().then(({ data }) => {
      if (!off) setMode(((data as { job_mode?: JobMode } | null)?.job_mode) ?? 'assign')
    })
    return () => { off = true }
  }, [supabase, companyId])

  const save = async (next: JobMode) => {
    setMsg(null)
    const { data, error } = await supabase.from('company_settings').update({ job_mode: next }).eq('id', companyId).select('id')
    if (error || !data?.length) { setMsg({ ok: false, text: t('modeFailed') }); return }
    setMode(next)
    setMsg({ ok: true, text: t('modeSaved') })
  }

  if (!mode) return null
  return (
    <div data-testid="jobs-mode" data-mode={mode} style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: 'var(--space-3)', borderRadius: 10, border: '1px solid rgb(var(--border))' }}>
      <label htmlFor="jobs-mode-select" style={{ fontWeight: 600, fontSize: 14 }}>{t('modeLabel')}</label>
      <select id="jobs-mode-select" className="input" data-testid="jobs-mode-select" value={mode} style={{ maxWidth: 360 }}
        onChange={(e) => save(e.target.value as JobMode)}>
        {MODES.map((m) => <option key={m} value={m}>{t(`modes.${m}`)}</option>)}
      </select>
      <span style={muted}>{t(`modeHelp.${mode}`)}</span>
      {msg && <span data-testid="jobs-mode-msg" role="status" style={{ fontSize: 13, color: msg.ok ? 'rgb(var(--success))' : 'rgb(var(--error))' }}>{msg.text}</span>}
    </div>
  )
}
