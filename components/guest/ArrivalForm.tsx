'use client'

import { useMemo, useState, type FormEvent } from 'react'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { runGuestAction } from '@/lib/offline/guestOutbox'
import { TRANSPORTS, type ArrivalDetails, type Transport } from '@/lib/guest/tripInfo'

// Guest portal PR 2 (migration 120): the guest's arrival details. Saved through
// guest_save_arrival(code, token, details), which accepts only the main guest link and refuses
// after pickup or for a cancelled booking.

export default function ArrivalForm({ code, token, initial, locked }: {
  code: string
  token: string
  initial: ArrivalDetails | null
  locked: boolean
}) {
  const t = useTranslations('guestPortal.arrival')
  const tOff = useTranslations('guestOffline')
  const supabase = useMemo(() => createClient(), [])
  const [form, setForm] = useState({
    arrival_time: initial?.arrival_time ?? '',
    transport: (initial?.transport ?? '') as Transport | '',
    transport_ref: initial?.transport_ref ?? '',
    needs_parking: initial?.needs_parking ?? false,
    note: initial?.note ?? '',
  })
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const disabled = locked || busy

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true); setMsg(null)
    // No signal: kept on the phone and sent automatically later (lib/offline/guestOutbox).
    const r = await runGuestAction(supabase, {
      kind: 'arrival', code, token, args: { details: { ...form, transport: form.transport || null } }, files: [],
    })
    setBusy(false)
    if (!r.ok) {
      const key = ['locked', 'invalid_input', 'disabled'].includes(r.error) ? r.error : 'generic'
      setMsg({ ok: false, text: t(`errors.${key}`) })
      return
    }
    setMsg({ ok: true, text: r.queued ? tOff('queued') : t('saved') })
  }

  const field: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 'var(--space-1)' }
  const showRef = form.transport === 'train' || form.transport === 'plane'

  return (
    <form onSubmit={submit} data-testid="arrival-form" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
      {locked && <p data-testid="arrival-locked" role="note" style={{ margin: 0, color: 'rgb(var(--muted))' }}>{t('locked')}</p>}
      <label style={field}>
        <span className="label">{t('time')}</span>
        <input type="time" className="input" data-testid="arrival-time" value={form.arrival_time} disabled={disabled}
          onChange={(e) => setForm((f) => ({ ...f, arrival_time: e.target.value }))} style={{ maxWidth: 160 }} />
      </label>
      <label style={field}>
        <span className="label">{t('transport')}</span>
        <select className="input" data-testid="arrival-transport" value={form.transport} disabled={disabled}
          onChange={(e) => setForm((f) => ({ ...f, transport: e.target.value as Transport | '' }))} style={{ maxWidth: 260 }}>
          <option value="">{t('transportChoose')}</option>
          {TRANSPORTS.map((x) => <option key={x} value={x}>{t(`transports.${x}`)}</option>)}
        </select>
      </label>
      {showRef && (
        <label style={field}>
          <span className="label">{form.transport === 'plane' ? t('flightNumber') : t('trainNumber')}</span>
          <input className="input" data-testid="arrival-ref" maxLength={50} value={form.transport_ref} disabled={disabled}
            onChange={(e) => setForm((f) => ({ ...f, transport_ref: e.target.value }))} style={{ maxWidth: 260 }} />
        </label>
      )}
      <label style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
        <input type="checkbox" data-testid="arrival-parking" checked={form.needs_parking} disabled={disabled}
          onChange={(e) => setForm((f) => ({ ...f, needs_parking: e.target.checked }))} />
        {t('parking')}
      </label>
      <label style={field}>
        <span className="label">{t('note')}</span>
        <textarea className="input" rows={3} maxLength={1000} data-testid="arrival-note" value={form.note} disabled={disabled}
          placeholder={t('notePlaceholder')} onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))}
          style={{ width: '100%', resize: 'vertical', fontFamily: 'inherit' }} />
      </label>
      {!locked && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', flexWrap: 'wrap' }}>
          <button type="submit" className="btn btn-primary" disabled={disabled} data-testid="arrival-save">{t('save')}</button>
          {msg && <span role="status" data-testid="arrival-msg" data-ok={msg.ok ? 'true' : 'false'}
            style={{ fontSize: 14, color: msg.ok ? 'rgb(var(--success))' : 'rgb(var(--danger))' }}>{msg.text}</span>}
        </div>
      )}
    </form>
  )
}
