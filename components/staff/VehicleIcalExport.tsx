'use client'

import { useEffect, useState } from 'react'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { useConfirm } from "@/components/ui/useConfirm";
import { hint } from '@/lib/ui/hint'

// Booking system PR 7: the vehicle's iCal export link, on the vehicle page.
// Everyone sees the link; admins (or can_manage) create it or replace it with a new one.

interface Props {
  vehicleId: string
  companyId: string | null
  canManage: boolean
}

export default function VehicleIcalExport({ vehicleId, companyId, canManage }: Props) {
  const t = useTranslations('vehicleDetail.icalExport')
  const tHint = useTranslations('hints')
  const [confirmDialog, askConfirm] = useConfirm()
  const [token, setToken] = useState<string | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')

  useEffect(() => {
    if (!companyId) return
    let cancelled = false
    createClient()
      .from('vehicle_ical_exports')
      .select('token')
      .eq('vehicle_id', vehicleId)
      .eq('company_id', companyId)
      .maybeSingle()
      .then(({ data }) => {
        if (cancelled) return
        setToken(data?.token ?? null)
        setLoaded(true)
      })
    return () => { cancelled = true }
  }, [vehicleId, companyId])

  const url = token && typeof window !== 'undefined' ? `${window.location.origin}/api/ical/${token}.ics` : ''

  const createLink = async () => {
    if (!companyId) return
    if (token && !(await askConfirm(t('confirmReplace'), { danger: true }))) return
    setBusy(true)
    setMsg('')
    const supabase = createClient()
    const newToken = crypto.randomUUID()
    const { error } = token
      ? await supabase.from('vehicle_ical_exports').update({ token: newToken, created_at: new Date().toISOString() })
          .eq('vehicle_id', vehicleId).eq('company_id', companyId)
      : await supabase.from('vehicle_ical_exports').insert({ vehicle_id: vehicleId, company_id: companyId, token: newToken })
    if (error) setMsg(t('error'))
    else { setToken(newToken); setMsg(token ? t('replaced') : '') }
    setBusy(false)
  }

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url)
      setMsg(t('copied'))
    } catch {
      setMsg('')
    }
  }

  return (
    <div className="surface" style={{ padding: 'var(--space-6)' }} data-testid="ical-export">
      {confirmDialog}
      <div style={{ fontSize: '16px', fontWeight: 600, color: 'rgb(var(--text))', marginBottom: 'var(--space-2)' }}>{t('title')}</div>
      <p className="helper-text" style={{ marginTop: 0, marginBottom: 'var(--space-4)' }}>{t('helper')}</p>

      {loaded && token && (
        <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', alignItems: 'center', marginBottom: 'var(--space-3)' }}>
          <input readOnly className="input" value={url} data-testid="ical-url" onFocus={(e) => e.currentTarget.select()}
            style={{ flex: '1 1 260px', fontFamily: 'monospace', fontSize: '12px' }} />
          <button type="button" className="btn btn-secondary" onClick={copy} data-testid="ical-copy" {...hint(tHint('icalCopy'))}>{t('copy')}</button>
        </div>
      )}
      {loaded && !token && !canManage && <p className="helper-text" style={{ margin: 0 }}>{t('none')}</p>}

      {canManage && loaded && (
        <button type="button" className={token ? 'btn btn-secondary' : 'btn btn-primary'} disabled={busy} onClick={createLink} data-testid="ical-create" {...hint(tHint('icalCreate'))}>
          {token ? t('replace') : t('create')}
        </button>
      )}
      {msg && <p role="status" data-testid="ical-msg" style={{ margin: 'var(--space-2) 0 0', fontSize: '13px', color: 'rgb(var(--muted))' }}>{msg}</p>}
    </div>
  )
}
