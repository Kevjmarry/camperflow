'use client'

import { useEffect, useMemo, useState } from 'react'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { currentSubscription, disableGuestPush, enableGuestPush, pushSupport } from '@/lib/notifications/pushClient'

// Push notifications PR 4: "Trip reminders on this phone" on the guest's trip page.
// Shown only where web push works without installing the app (Android, desktop, or an iPhone
// already running the home-screen app) and when the company has a guest push switched on.
// Otherwise it renders an empty marker (data-state says why) and the guest keeps the emails.

type State = 'loading' | 'unsupported' | 'unavailable' | 'off' | 'on'

export default function GuestPushCard({ code, token, locale }: { code: string; token: string; locale: string }) {
  const t = useTranslations('guestPortal.push')
  const supabase = useMemo(() => createClient(), [])
  const [state, setState] = useState<State>('loading')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')

  useEffect(() => {
    let cancelled = false
    const run = async () => {
      const support = pushSupport()
      if (support !== 'supported') { if (!cancelled) setState('unsupported'); return }
      const sub = await currentSubscription().catch(() => null)
      const { data } = await supabase.rpc('get_guest_push', { p_code: code, p_token: token, p_endpoint: sub?.endpoint ?? null })
      const res = data as { available?: boolean; registered?: boolean } | null
      if (cancelled) return
      if (!res?.available) setState('unavailable')
      else setState(res.registered ? 'on' : 'off')
    }
    void run().catch(() => { if (!cancelled) setState('unavailable') })
    return () => { cancelled = true }
  }, [supabase, code, token])

  if (state !== 'on' && state !== 'off') {
    return <div data-testid="guest-push" data-state={state} hidden />
  }

  async function turnOn() {
    setBusy(true); setMsg('')
    const res = await enableGuestPush(supabase, code, token, locale).catch(() => 'error' as const)
    setBusy(false)
    if (res === 'ok') { setState('on'); setMsg(t('enabled')) }
    else setMsg(res === 'denied' ? t('denied') : res === 'too_many' ? t('tooMany') : t('error'))
  }

  async function turnOff() {
    setBusy(true); setMsg('')
    const ok = await disableGuestPush(supabase, code, token).catch(() => false)
    setBusy(false)
    if (ok) { setState('off'); setMsg(t('disabled')) } else setMsg(t('error'))
  }

  return (
    <section
      data-testid="guest-push"
      data-state={state}
      style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', padding: 'var(--space-4)', border: '1px solid rgb(var(--border))', borderRadius: '12px' }}
    >
      <h2 style={{ margin: 0, fontSize: '18px', color: 'rgb(var(--text))' }}>{t('title')}</h2>
      <p style={{ margin: 0, color: 'rgb(var(--muted))', fontSize: '14px' }}>{state === 'on' ? t('on') : t('text')}</p>
      <div>
        {state === 'on' ? (
          <button type="button" className="btn btn-secondary" data-testid="guest-push-disable" disabled={busy} onClick={turnOff}>{t('turnOff')}</button>
        ) : (
          <button type="button" className="btn btn-primary" data-testid="guest-push-enable" disabled={busy} onClick={turnOn}>{t('turnOn')}</button>
        )}
      </div>
      {msg && <p role="status" data-testid="guest-push-msg" style={{ margin: 0 }}>{msg}</p>}
    </section>
  )
}
