'use client'

import { useEffect, useMemo, useState } from 'react'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'

// Guest portal PR 6a (migration 124): the "ask guests for trip photos" switch on the Guest content
// page (off by default). Managers save (RLS); scoped to the company. Saves on its own.

export default function TripPhotosSettings({ companyId, isAdmin }: { companyId: string; isAdmin: boolean }) {
  const t = useTranslations('tripPhotosSettings')
  const supabase = useMemo(() => createClient(), [])
  const [enabled, setEnabled] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => {
    let alive = true
    supabase.from('company_settings').select('guest_trip_photos_enabled').eq('id', companyId).maybeSingle()
      .then(({ data }) => {
        if (!alive) return
        setEnabled((data as { guest_trip_photos_enabled?: boolean } | null)?.guest_trip_photos_enabled === true)
        setLoaded(true)
      })
    return () => { alive = false }
  }, [supabase, companyId])

  const save = async (value: boolean) => {
    setBusy(true); setMsg(null)
    const { data, error } = await supabase.from('company_settings').update({ guest_trip_photos_enabled: value }).eq('id', companyId).select('id')
    setBusy(false)
    if (error || !data?.length) { setMsg({ ok: false, text: t('saveFailed') }); return }
    setEnabled(value)
    setMsg({ ok: true, text: t('saved') })
  }

  return (
    <div data-testid="trip-photos-settings" data-loaded={loaded ? 'true' : 'false'} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
      <label style={{ display: 'flex', gap: 'var(--space-3)', alignItems: 'flex-start' }}>
        <input type="checkbox" checked={enabled} disabled={!isAdmin || busy || !loaded} onChange={(e) => save(e.target.checked)}
          data-testid="trip-photos-enabled" style={{ marginTop: 4 }} />
        <span>
          <span className="label" style={{ display: 'block' }}>{t('label')}</span>
          <span className="helper-text">{t('helper')}</span>
        </span>
      </label>
      {msg && <span role="status" data-testid="trip-photos-msg" data-ok={msg.ok ? 'true' : 'false'}
        style={{ fontSize: 14, color: msg.ok ? 'rgb(var(--success))' : 'rgb(var(--danger))' }}>{msg.text}</span>}
    </div>
  )
}
