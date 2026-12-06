'use client'

import { useEffect, useMemo, useState } from 'react'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'

// Guest portal PR 5 (migration 123): out-of-hours return on the Guest content page. Guests see it
// only when it's switched on AND there are key-box instructions, and only on return day. Managers
// save (RLS); scoped to the company. Saves on its own.

export default function SelfReturnSettings({ companyId, isAdmin }: { companyId: string; isAdmin: boolean }) {
  const t = useTranslations('selfReturnSettings')
  const supabase = useMemo(() => createClient(), [])
  const [enabled, setEnabled] = useState(false)
  const [text, setText] = useState('')
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => {
    let alive = true
    supabase.from('company_settings').select('guest_self_return_enabled, guest_self_return_instructions').eq('id', companyId).maybeSingle()
      .then(({ data }) => {
        if (!alive) return
        const s = data as { guest_self_return_enabled?: boolean; guest_self_return_instructions?: string | null } | null
        setEnabled(s?.guest_self_return_enabled === true)
        setText(s?.guest_self_return_instructions ?? '')
        setLoaded(true)
      })
    return () => { alive = false }
  }, [supabase, companyId])

  const save = async () => {
    if (enabled && !text.trim()) { setMsg({ ok: false, text: t('needInstructions') }); return }
    setBusy(true); setMsg(null)
    const { data, error } = await supabase.from('company_settings')
      .update({ guest_self_return_enabled: enabled, guest_self_return_instructions: text.trim() || null })
      .eq('id', companyId).select('id')
    setBusy(false)
    setMsg(error || !data?.length ? { ok: false, text: t('saveFailed') } : { ok: true, text: t('saved') })
  }

  const disabled = !isAdmin || busy || !loaded
  return (
    <div data-testid="self-return-settings" data-loaded={loaded ? 'true' : 'false'} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
      <label style={{ display: 'flex', gap: 'var(--space-3)', alignItems: 'flex-start' }}>
        <input type="checkbox" checked={enabled} disabled={disabled} onChange={(e) => { setEnabled(e.target.checked); setMsg(null) }}
          data-testid="self-return-enabled" style={{ marginTop: 4 }} />
        <span>
          <span className="label" style={{ display: 'block' }}>{t('label')}</span>
          <span className="helper-text">{t('helper')}</span>
        </span>
      </label>
      <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <span className="label">{t('instructions')}</span>
        <textarea className="input" rows={4} maxLength={2000} value={text} disabled={disabled} placeholder={t('placeholder')}
          onChange={(e) => { setText(e.target.value); setMsg(null) }} data-testid="self-return-instructions" />
        <span className="helper-text">{t('instructionsHelper')}</span>
      </label>
      {isAdmin && (
        <div><button type="button" className="btn btn-secondary" disabled={disabled} onClick={save} data-testid="self-return-save">{t('save')}</button></div>
      )}
      {msg && <span role="status" data-testid="self-return-msg" data-ok={msg.ok ? 'true' : 'false'}
        style={{ fontSize: 14, color: msg.ok ? 'rgb(var(--success))' : 'rgb(var(--danger))' }}>{msg.text}</span>}
    </div>
  )
}
