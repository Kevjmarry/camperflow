'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'

// Special arrangement (shown as such since 185; stored as bookings.free_stay, migration 179): a
// friends & family booking starts at 0, the balance-invoice reminder is off and nothing about
// payment goes out by itself. A manager may set a reduced price and add payments by hand; other
// staff only a deposit, asked for only when "Ask for the deposit" is on. Managers switch it.

export default function FreeStayCard({ companyId, bookingId, canEdit, onChange, initial }: {
  companyId: string; bookingId: string; canEdit: boolean; onChange: (free: boolean) => void
  /** Speed (Kevin 2026-12-25): the booking row the page already has; without it the card reads it. */
  initial?: { free_stay?: boolean | null; free_stay_deposit?: boolean | null }
}) {
  const t = useTranslations('bookingFreeStay')
  const supabase = useMemo(() => createClient(), [])
  const [free, setFree] = useState<boolean | null>(null)
  const [deposit, setDeposit] = useState(false)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const changed = useRef(onChange)
  useEffect(() => { changed.current = onChange }, [onChange])

  useEffect(() => {
    let alive = true
    if (initial) {
      Promise.resolve().then(() => {
        if (!alive) return
        setFree(initial.free_stay === true)
        setDeposit(initial.free_stay_deposit === true)
        changed.current(initial.free_stay === true)
      })
      return () => { alive = false }
    }
    supabase.from('bookings').select('free_stay, free_stay_deposit').eq('id', bookingId).eq('company_id', companyId).maybeSingle()
      .then(({ data }) => {
        if (!alive || !data) return
        setFree(data.free_stay === true)
        setDeposit(data.free_stay_deposit === true)
        changed.current(data.free_stay === true)
      })
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the page's row is for the first load only
  }, [supabase, companyId, bookingId])

  const save = async (patch: { free_stay?: boolean; free_stay_deposit?: boolean }) => {
    const before = { free, deposit }
    setBusy(true); setMsg(null)
    // Show the change at once (a checkbox must follow the click); put it back if the save fails.
    if (patch.free_stay !== undefined) setFree(patch.free_stay)
    if (patch.free_stay_deposit !== undefined) setDeposit(patch.free_stay_deposit)
    const { data, error } = await supabase.from('bookings').update(patch).eq('id', bookingId).eq('company_id', companyId)
      .select('free_stay, free_stay_deposit').maybeSingle()
    setBusy(false)
    if (error || !data) { setFree(before.free); setDeposit(before.deposit); setMsg({ ok: false, text: t('saveFailed') }); return }
    setFree(data.free_stay === true)
    setDeposit(data.free_stay_deposit === true)
    setMsg({ ok: true, text: t('saved') })
    changed.current(data.free_stay === true)
  }

  if (free === null || (!free && !canEdit)) return null
  const muted: React.CSSProperties = { margin: 0, fontSize: 13, color: 'rgb(var(--muted))' }
  return (
    <section data-testid="free-stay" data-free={free ? 'true' : 'false'} data-deposit={deposit ? 'true' : 'false'}
      style={{ padding: 'var(--space-4)', display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', border: free ? '1px solid rgb(var(--accent) / 0.4)' : undefined, borderRadius: 'var(--radius)', background: free ? 'rgb(var(--accent) / 0.06)' : undefined }}>
      <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontWeight: 600 }}>
        <input type="checkbox" data-testid="free-stay-toggle" checked={free} disabled={!canEdit || busy}
          onChange={(e) => save({ free_stay: e.target.checked })} style={{ width: 18, height: 18 }} />
        {t('title')}
      </label>
      <p style={muted}>{free ? t('onHelp') : t('offHelp')}</p>
      {free && (
        <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 14 }}>
          <input type="checkbox" data-testid="free-stay-deposit" checked={deposit} disabled={!canEdit || busy}
            onChange={(e) => save({ free_stay_deposit: e.target.checked })} />
          {t('deposit')}
        </label>
      )}
      {msg && <p role={msg.ok ? 'status' : 'alert'} data-testid="free-stay-msg" style={{ ...muted, color: msg.ok ? undefined : 'rgb(var(--danger))' }}>{msg.text}</p>}
    </section>
  )
}
