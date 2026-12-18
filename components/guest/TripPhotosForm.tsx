'use client'

import { useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { runGuestAction } from '@/lib/offline/guestOutbox'
import { useConfirm } from "@/components/ui/useConfirm";

// Guest portal PR 6a (migration 124): the guest shares trip photos for the company's marketing.
// Nothing uploads without the consent tick; the exact consent wording shown is stored with each
// photo. Consent can be withdrawn at any time (all photos of the booking).

const ERRORS = ['closed', 'disabled', 'too_many', 'photos', 'upload', 'invalid_input', 'not_found']

export default function TripPhotosForm({ code, token, locale, companyName, open, remaining, shared, withdrawn }: {
  code: string; token: string; locale: string; companyName: string; open: boolean; remaining: number; shared: number; withdrawn: boolean
}) {
  const t = useTranslations('guestPortal.photos')
  const tOff = useTranslations('guestOffline')
  const [confirmDialog, askConfirm] = useConfirm()
  const router = useRouter()
  const supabase = useMemo(() => createClient(), [])
  const [files, setFiles] = useState<File[]>([])
  const [consent, setConsent] = useState(false)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const consentText = t('consent', { company: companyName })
  const errorText = (e?: string) => t(`errors.${e && ERRORS.includes(e) ? e : 'generic'}`)

  const share = async () => {
    if (!consent) { setMsg({ ok: false, text: t('errors.consent') }); return }
    if (files.length === 0) { setMsg({ ok: false, text: t('errors.noPhotos') }); return }
    setBusy(true); setMsg(null)
    // No signal: kept on the phone and sent automatically later (lib/offline/guestOutbox).
    const r = await runGuestAction(supabase, {
      kind: 'tripPhotos', code, token, args: { consentText, locale: locale.slice(0, 2).toLowerCase() }, files,
    })
    setBusy(false)
    if (!r.ok) { setMsg({ ok: false, text: errorText(r.error) }); return }
    setFiles([]); setConsent(false)
    setMsg({ ok: true, text: r.queued ? tOff('queued') : t('shared') })
    if (!r.queued) router.refresh()
  }

  const withdraw = async () => {
    if (!(await askConfirm(t('withdrawConfirm'), { danger: true }))) return
    setBusy(true); setMsg(null)
    const { data, error } = await supabase.rpc('guest_withdraw_trip_photo_consent', { p_code: code, p_token: token })
    setBusy(false)
    const r = data as { ok?: boolean; error?: string } | null
    if (error || !r?.ok) { setMsg({ ok: false, text: errorText(r?.error) }); return }
    setMsg({ ok: true, text: t('withdrawn') })
    router.refresh()
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
      {confirmDialog}
      {open && remaining > 0 && (
        <div data-testid="photos-form" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          <input type="file" accept="image/*" multiple disabled={busy}
            onChange={(e) => { const picked = Array.from(e.target.files ?? []); if (picked.length) setFiles((f) => [...f, ...picked].slice(0, remaining)); e.target.value = ''; setMsg(null) }}
            data-testid="photos-input" />
          {files.length > 0 && (
            <span style={{ fontSize: 13 }} data-testid="photos-selected" data-count={files.length}>{t('selected', { count: files.length, max: remaining })}</span>
          )}
          <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 14 }}>
            <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} disabled={busy} data-testid="photos-consent" style={{ marginTop: 3 }} />
            <span data-testid="photos-consent-text">{consentText}</span>
          </label>
          <div>
            <button type="button" className="btn btn-primary" disabled={busy} onClick={share} data-testid="photos-share">{busy ? t('sending') : t('share')}</button>
          </div>
        </div>
      )}
      {open && remaining <= 0 && <p style={{ margin: 0, fontSize: 14 }} data-testid="photos-full">{t('full')}</p>}
      {shared > 0 && !withdrawn && (
        <div>
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={withdraw} data-testid="photos-withdraw">{t('withdraw')}</button>
        </div>
      )}
      {msg && <span role="status" data-testid="photos-msg" data-ok={msg.ok ? 'true' : 'false'}
        style={{ fontSize: 14, color: msg.ok ? 'rgb(var(--success))' : 'rgb(var(--danger))' }}>{msg.text}</span>}
    </div>
  )
}
