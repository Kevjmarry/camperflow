'use client'

import { useMemo, useState } from 'react'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { hint } from '@/lib/ui/hint'

// Staff step plans B (249, Kevin 2027-01-01): handover staff who are stuck on something only a
// manager can do (approve a driver, add a contract template) tell the managers with one tap
// instead of leaving the screen. ask_manager() sends one push per booking, reason and day.
// It says plainly when no manager has notifications on, so nobody waits for an answer that
// can't come.

export default function AskManager({ bookingId, reason }: { bookingId: string; reason: 'driver' | 'contract' }) {
  const t = useTranslations('askManager')
  const th = useTranslations('hints')
  const supabase = useMemo(() => createClient(), [])
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<'sent' | 'nobody' | 'failed' | null>(null)

  const ask = async () => {
    setBusy(true)
    const { data, error } = await supabase.rpc('ask_manager', { p_booking_id: bookingId, p_reason: reason })
    setBusy(false)
    const res = data as { ok?: boolean; sent?: number } | null
    setResult(error || !res?.ok ? 'failed' : (res.sent ?? 0) > 0 ? 'sent' : 'nobody')
  }

  return (
    <div data-testid="ask-manager" data-reason={reason} data-result={result ?? ''} style={{ display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'flex-start' }}>
      <p style={{ margin: 0, fontSize: 14 }}>{t(`why.${reason}`)}</p>
      {result !== 'sent' && (
        <button type="button" className="btn btn-primary" data-testid="ask-manager-button" {...hint(th('bkAskManager'))} disabled={busy} onClick={ask}>{t('button')}</button>
      )}
      {result && (
        <p data-testid="ask-manager-msg" role="status" style={{ margin: 0, fontSize: 13, color: result === 'sent' ? 'rgb(var(--success))' : 'rgb(var(--error))' }}>{t(`result.${result}`)}</p>
      )}
    </div>
  )
}
