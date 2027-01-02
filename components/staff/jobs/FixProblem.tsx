'use client'

import { useMemo, useState } from 'react'
import { useTranslations } from 'next-intl'
import { hint } from '@/lib/ui/hint'
import { createClient } from '@/lib/supabase/client'

// Staff step plans B (249, Kevin 2027-01-01): "Fixed" on a van problem. Only the person on the
// problem, a mechanic or a manager sees it; tapping it asks what was done (optional note) before
// the problem closes. The database (resolve_issue) checks the same rule; this only asks.

const FIX_ERRORS = ['not_staff', 'note_too_long', 'not_found', 'not_allowed']

/** May this person mark the problem fixed? Same rule as issue_resolve_allowed() in 249. */
export function canFixProblem(me: { profile_id: string; manager: boolean; mechanic: boolean } | null | undefined, ownerId: string | null | undefined): boolean {
  if (!me) return false
  return me.manager || me.mechanic || (!!ownerId && ownerId === me.profile_id)
}

export default function FixProblem({ issueId, onDone, testId = 'fix-problem', small }: {
  issueId: string; onDone: () => void; testId?: string; small?: boolean
}) {
  const t = useTranslations('staffJobs.fix')
  const th = useTranslations('hints')
  const supabase = useMemo(() => createClient(), [])
  const [open, setOpen] = useState(false)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const save = async () => {
    setBusy(true)
    setError(null)
    const { data, error: e } = await supabase.rpc('resolve_issue', { p_issue_id: issueId, p_note: note.trim() || null })
    setBusy(false)
    const res = data as { ok?: boolean; error?: string } | null
    if (e || !res?.ok) {
      setError(t(`errors.${res?.error && FIX_ERRORS.includes(res.error) ? res.error : 'failed'}`))
      return
    }
    setOpen(false)
    onDone()
  }

  if (!open) {
    return (
      <button type="button" className={small ? 'btn btn-secondary' : 'btn btn-primary'} data-testid={testId} data-issue-id={issueId} {...hint(th('tmFixOpen'))}
        style={small ? { fontSize: 13, padding: '4px 12px', flexShrink: 0 } : undefined} onClick={() => setOpen(true)}>
        {t('button')}
      </button>
    )
  }
  return (
    <div data-testid="fix-problem-form" data-issue-id={issueId} style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: '1 1 100%', minWidth: 0 }}>
      <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
        {t('noteLabel')}
        <textarea className="input" data-testid="fix-problem-note" rows={2} maxLength={500} value={note} placeholder={t('notePlaceholder')}
          onChange={(e) => setNote(e.target.value)} style={{ width: '100%', resize: 'vertical' }} />
      </label>
      <span style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <button type="button" className="btn btn-primary" disabled={busy} data-testid="fix-problem-confirm" {...hint(th('tmFixConfirm'))} onClick={save}>{t('confirm')}</button>
        <button type="button" className="btn" disabled={busy} data-testid="fix-problem-cancel" onClick={() => { setOpen(false); setError(null) }}>{t('cancel')}</button>
      </span>
      {error && <span data-testid="fix-problem-error" role="alert" style={{ fontSize: 13, color: 'rgb(var(--error))' }}>{error}</span>}
    </div>
  )
}
