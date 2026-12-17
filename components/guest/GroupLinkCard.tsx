'use client'

import { useEffect, useMemo, useState } from 'react'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { useConfirm } from "@/components/ui/useConfirm";

// Guest portal PR 2 (migration 120): the main guest makes a read-only link for co-drivers, and can
// reset it (the old link stops working). guest_group_link() accepts only the main guest link.

export default function GroupLinkCard({ code, token, locale, initialToken }: {
  code: string
  token: string
  locale: string
  initialToken: string | null
}) {
  const t = useTranslations('guestPortal.groupLink')
  const [confirmDialog, askConfirm] = useConfirm()
  const supabase = useMemo(() => createClient(), [])
  const [groupToken, setGroupToken] = useState<string | null>(initialToken)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  // Browser-only values, read after the first render so server and client markup match.
  const [origin, setOrigin] = useState('')
  const [canShare, setCanShare] = useState(false)
  useEffect(() => {
    Promise.resolve().then(() => { setOrigin(window.location.origin); setCanShare(typeof navigator.share === 'function') })
  }, [])

  const url = groupToken ? `${origin}/${locale}/guest?code=${encodeURIComponent(code)}&token=${groupToken}` : ''

  const make = async (reset: boolean) => {
    if (reset && !(await askConfirm(t('resetConfirm'), { danger: true }))) return
    setBusy(true); setMsg(null)
    const { data, error } = await supabase.rpc('guest_group_link', { p_code: code, p_token: token, p_reset: reset })
    setBusy(false)
    const r = data as { ok?: boolean; token?: string } | null
    if (error || !r?.ok || !r.token) { setMsg({ ok: false, text: t('error') }); return }
    setGroupToken(r.token)
    setMsg({ ok: true, text: reset ? t('resetDone') : t('created') })
  }

  const copy = async () => {
    try { await navigator.clipboard.writeText(url); setMsg({ ok: true, text: t('copied') }) }
    catch { setMsg({ ok: false, text: t('copyFailed') }) }
  }

  const share = async () => {
    try { await navigator.share({ title: t('title'), url }) } catch { /* closed by the guest */ }
  }

  return (
    <section className="surface" data-testid="guest-group-link" data-has-link={groupToken ? 'true' : 'false'}
      style={{ padding: 'var(--space-4)', marginTop: 'var(--space-5)', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
      {confirmDialog}
      <div>
        <h3 style={{ fontSize: '18px', marginBottom: 'var(--space-1)' }}>{t('title')}</h3>
        <p style={{ color: 'rgb(var(--muted))', fontSize: '14px', margin: 0 }}>{t('text')}</p>
      </div>
      {groupToken ? (
        <>
          <input className="input" readOnly value={url} data-testid="group-link-url" onFocus={(e) => e.target.select()} />
          <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-primary" onClick={copy} disabled={busy} data-testid="group-link-copy">{t('copy')}</button>
            {canShare && (
              <button type="button" className="btn btn-secondary" onClick={share} disabled={busy} data-testid="group-link-share">{t('share')}</button>
            )}
            <button type="button" className="btn btn-secondary" onClick={() => make(true)} disabled={busy} data-testid="group-link-reset">{t('reset')}</button>
          </div>
        </>
      ) : (
        <div>
          <button type="button" className="btn btn-primary" onClick={() => make(false)} disabled={busy} data-testid="group-link-create">{t('create')}</button>
        </div>
      )}
      {msg && <span role="status" data-testid="group-link-msg" data-ok={msg.ok ? 'true' : 'false'}
        style={{ fontSize: 14, color: msg.ok ? 'rgb(var(--success))' : 'rgb(var(--danger))' }}>{msg.text}</span>}
    </section>
  )
}
