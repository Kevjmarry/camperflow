'use client'

import { useMemo, useState } from 'react'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { useConfirm } from "@/components/ui/useConfirm";
import { hint } from '@/lib/ui/hint'

// A published T&C or contract version (migration 168, Epic setup item 19):
// - Delete: only while no guest has accepted it and no contract uses it (a mistaken upload). If it
//   was the current one, the version before it is current again. Used versions stay as proof: the
//   database refuses with "in_use".
// - Stop using: the current version is retired without a replacement (guests see no T&Cs / staff
//   no contract of this type and language until a new one is published).
// Managers only (the database functions check the caller's company and rights).

export default function LegalVersionActions({ id, current, onDone }: { id: string; current: boolean; onDone: () => void | Promise<unknown> }) {
  const t = useTranslations('staffTerms.versions')
  const tHint = useTranslations('hints')
  const [confirmDialog, askConfirm] = useConfirm()
  const supabase = useMemo(() => createClient(), [])
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  const run = async (fn: 'delete_legal_version' | 'retire_legal_version') => {
    if (!(await askConfirm(t(fn === 'delete_legal_version' ? 'confirmDelete' : 'confirmStop'), { danger: true }))) return
    setBusy(true); setMsg(null)
    const { data, error } = await supabase.rpc(fn, { p_id: id })
    setBusy(false)
    if (error) {
      setMsg({ ok: false, text: /in_use/.test(error.message) ? t('inUse') : t('actionFailed') })
      return
    }
    const restored = (data as { restored_version?: number | null } | null)?.restored_version
    setMsg({ ok: true, text: fn === 'retire_legal_version' ? t('stopped') : restored ? t('deletedRestored', { version: restored }) : t('deleted') })
    await onDone()
  }

  return (
    <span style={{ display: 'inline-flex', flexWrap: 'wrap', gap: 'var(--space-2)', alignItems: 'center' }}>
      {confirmDialog}
      <button type="button" className="btn btn-secondary" disabled={busy} data-testid="legal-delete" {...hint(tHint('legalDelete'))}
        onClick={() => void run('delete_legal_version')} style={{ fontSize: 13, color: 'rgb(var(--danger))' }}>{t('delete')}</button>
      {current && (
        <button type="button" className="btn btn-secondary" disabled={busy} data-testid="legal-stop" {...hint(tHint('legalStop'))}
          onClick={() => void run('retire_legal_version')} style={{ fontSize: 13 }}>{t('stopUsing')}</button>
      )}
      {msg && <span role="status" data-testid="legal-action-msg" data-ok={msg.ok ? 'true' : 'false'}
        style={{ fontSize: 13, color: msg.ok ? 'rgb(var(--success))' : 'rgb(var(--danger))' }}>{msg.text}</span>}
    </span>
  )
}
