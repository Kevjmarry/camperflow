'use client'

import { useEffect, useMemo, useState } from 'react'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'

// Contracts D3 (migration 130): the company asks guests for their own vehicle photos at pickup and
// return, on the Guest content page. Off by default. Managers save (RLS); scoped to the company.

export default function VehiclePhotosSettings({ companyId, isAdmin }: { companyId: string; isAdmin: boolean }) {
  const t = useTranslations('vehiclePhotosSettings')
  const supabase = useMemo(() => createClient(), [])
  const [enabled, setEnabled] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => {
    let alive = true
    supabase.from('company_settings').select('guest_vehicle_photos_enabled').eq('id', companyId).maybeSingle()
      .then(({ data }) => {
        if (!alive) return
        setEnabled((data as { guest_vehicle_photos_enabled?: boolean } | null)?.guest_vehicle_photos_enabled === true)
        setLoaded(true)
      })
    return () => { alive = false }
  }, [supabase, companyId])

  const save = async () => {
    setBusy(true); setMsg(null)
    const { data, error } = await supabase.from('company_settings')
      .update({ guest_vehicle_photos_enabled: enabled }).eq('id', companyId).select('id')
    setBusy(false)
    setMsg(error || !data?.length ? { ok: false, text: t('saveFailed') } : { ok: true, text: t('saved') })
  }

  const disabled = !isAdmin || busy || !loaded
  return (
    <div data-testid="vehicle-photos-settings" data-loaded={loaded ? 'true' : 'false'} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
      <label style={{ display: 'flex', gap: 'var(--space-3)', alignItems: 'flex-start' }}>
        <input type="checkbox" checked={enabled} disabled={disabled} onChange={(e) => { setEnabled(e.target.checked); setMsg(null) }}
          data-testid="vehicle-photos-enabled" style={{ marginTop: 4 }} />
        <span>
          <span className="label" style={{ display: 'block' }}>{t('label')}</span>
          <span className="helper-text">{t('helper')}</span>
        </span>
      </label>
      {isAdmin && (
        <div><button type="button" className="btn btn-secondary" disabled={disabled} onClick={save} data-testid="vehicle-photos-save">{t('save')}</button></div>
      )}
      {msg && <span role="status" data-testid="vehicle-photos-msg" data-ok={msg.ok ? 'true' : 'false'}
        style={{ fontSize: 14, color: msg.ok ? 'rgb(var(--success))' : 'rgb(var(--danger))' }}>{msg.text}</span>}
    </div>
  )
}
