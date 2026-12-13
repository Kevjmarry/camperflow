'use client'

import { useEffect, useMemo, useState } from 'react'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { ID_PHOTO_RETENTION } from '@/lib/privacy/idPhotoRetention'
import { useSectionSave } from '@/components/staff/company/SaveRegistry'

// ID photo retention (migration 129), on the Company settings page: how many days after the
// trip ID document photos are deleted automatically. Saved by the page's one Save button: only this
// column, scoped to the company (RLS lets managers write company_settings).

export default function IdPhotoRetentionSection({ companyId, isAdmin }: { companyId: string; isAdmin: boolean }) {
  const t = useTranslations('idPhotoRetention')
  const supabase = useMemo(() => createClient(), [])
  const [days, setDays] = useState(String(ID_PHOTO_RETENTION.default))
  const [base, setBase] = useState(String(ID_PHOTO_RETENTION.default))
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => {
    let cancelled = false
    supabase.from('company_settings').select('id_photo_retention_days').eq('id', companyId).maybeSingle()
      .then(({ data }) => {
        if (cancelled) return
        const v = (data as { id_photo_retention_days?: number } | null)?.id_photo_retention_days
        if (typeof v === 'number') { setDays(String(v)); setBase(String(v)) }
        setLoaded(true)
      })
    return () => { cancelled = true }
  }, [supabase, companyId])

  async function save(): Promise<boolean> {
    setMsg(null)
    const n = Number(days)
    if (!(Number.isInteger(n) && n >= ID_PHOTO_RETENTION.min && n <= ID_PHOTO_RETENTION.max)) {
      setMsg({ ok: false, text: t('errorRange', { min: ID_PHOTO_RETENTION.min, max: ID_PHOTO_RETENTION.max }) }); return false
    }
    setBusy(true)
    const saved = days
    const { data, error } = await supabase.from('company_settings').update({ id_photo_retention_days: n }).eq('id', companyId).select('id')
    setBusy(false)
    if (error || !data?.length) { setMsg({ ok: false, text: t('errorSave') }); return false }
    setBase(saved)
    setMsg({ ok: true, text: t('saved') })
    return true
  }
  const dirty = loaded && days !== base
  useSectionSave('id-photos', isAdmin && dirty, save)

  return (
    <div id="id-photos" data-testid="id-photo-retention" data-loaded={loaded ? 'true' : 'false'} data-dirty={dirty ? 'true' : 'false'}>
      <h2 style={{ fontSize: '20px', marginBottom: 'var(--space-2)', color: 'rgb(var(--text))' }}>{t('title')}</h2>
      <p className="helper-text" style={{ marginBottom: 'var(--space-4)' }}>{t('helper')}</p>
      <div style={{ maxWidth: '220px' }}>
        <label htmlFor="id-photo-retention-days" className="label">{t('days')}</label>
        <input id="id-photo-retention-days" data-testid="id-photo-retention-days" type="number" inputMode="numeric" className="input"
          min={ID_PHOTO_RETENTION.min} max={ID_PHOTO_RETENTION.max} step={1} value={days}
          disabled={!isAdmin || busy || !loaded} style={{ width: '100%' }}
          onChange={(e) => { setDays(e.target.value); setMsg(null) }} />
      </div>
      {msg && <p role="status" data-testid="id-photo-retention-msg" style={{ margin: 'var(--space-3) 0 0', fontSize: 14, color: msg.ok ? 'rgb(var(--success))' : 'rgb(var(--danger))' }}>{msg.text}</p>}
    </div>
  )
}
