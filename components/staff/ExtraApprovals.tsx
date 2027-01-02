'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { localName, type I18n } from '@/lib/booking/pricing'
import { hint } from '@/lib/ui/hint'

// Extras phase 6 (migration 119): extras on a request or booking that need approval (e.g. early
// collection / late return). Managers approve or decline (a reason is required to decline); the
// others see the decision. A decision on the request carries over to its booking.
// Database functions only: extra_approval_items() / decide_extra_approval() check the company.

interface Item {
  extra_id: string; name: string | null; name_i18n: I18n | null
  status: 'pending' | 'approved' | 'declined'; note: string | null; decided_at: string | null; decided_by_name: string | null
}

export default function ExtraApprovals({ bookingId, requestId }: { bookingId?: string; requestId?: string }) {
  const t = useTranslations('bookingExtras.approvals')
  const th = useTranslations('hints')
  const lang = useLocale()
  const supabase = useMemo(() => createClient(), [])
  const [items, setItems] = useState<Item[]>([])
  const [canDecide, setCanDecide] = useState(false)
  const [declining, setDeclining] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    const { data } = await supabase.rpc('extra_approval_items', { p_booking_id: bookingId ?? null, p_request_id: requestId ?? null })
    const d = data as { ok?: boolean; can_decide?: boolean; items?: Item[] } | null
    if (d?.ok) { setItems(d.items ?? []); setCanDecide(!!d.can_decide) }
  }, [supabase, bookingId, requestId])
  useEffect(() => { Promise.resolve().then(load) }, [load])

  const decide = async (extraId: string, status: 'approved' | 'declined') => {
    setBusy(true); setError('')
    const { data } = await supabase.rpc('decide_extra_approval', {
      p_booking_id: bookingId ?? null, p_request_id: requestId ?? null, p_extra_id: extraId, p_status: status,
      p_note: status === 'declined' ? note.trim() : null,
    })
    setBusy(false)
    if (!(data as { ok?: boolean } | null)?.ok) { setError(t('error')); return }
    setDeclining(null); setNote('')
    await load()
  }

  if (items.length === 0) return null

  return (
    <div data-testid="extra-approvals" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', border: '1px solid rgb(var(--border))', borderRadius: 'var(--radius)', padding: 'var(--space-3)' }}>
      <strong style={{ fontSize: 14 }}>{t('title')}</strong>
      {/* Kevin 2026-12-28: on a request, say this box is only about the extra; the request is accepted below. */}
      {requestId && <p data-testid="extra-approvals-only" style={{ margin: 0, fontSize: 13, color: 'rgb(var(--muted))' }}>{t('onlyExtra')}</p>}
      {items.map((i) => (
        <div key={i.extra_id} data-testid="extra-approval" data-extra={i.extra_id} data-status={i.status}
          style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 14 }}>
          <div style={{ display: 'flex', gap: 'var(--space-3)', alignItems: 'center', flexWrap: 'wrap' }}>
            <span style={{ fontWeight: 500 }}>{localName(i.name_i18n, lang) || i.name || i.extra_id}</span>
            <span data-testid="extra-approval-status" style={{
              fontSize: 13, color: i.status === 'approved' ? 'rgb(var(--success))' : i.status === 'declined' ? 'rgb(var(--danger))' : 'rgb(var(--warning))',
            }}>
              {t(`status.${i.status}`)}{i.decided_by_name ? ` · ${i.decided_by_name}` : ''}{i.note ? ` · ${i.note}` : ''}
            </span>
          </div>
          {canDecide && declining !== i.extra_id && (
            <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
              {i.status !== 'approved' && (
                <button type="button" className="btn btn-secondary" data-testid="extra-approve" {...hint(th('bkExtraAllow'))} disabled={busy} onClick={() => decide(i.extra_id, 'approved')}>{t('approve')}</button>
              )}
              {i.status !== 'declined' && (
                <button type="button" className="btn btn-secondary" data-testid="extra-decline" {...hint(th('bkExtraDeny'))} disabled={busy} onClick={() => { setDeclining(i.extra_id); setNote('') }}>{t('decline')}</button>
              )}
            </div>
          )}
          {canDecide && declining === i.extra_id && (
            <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', alignItems: 'center' }}>
              <input className="input" data-testid="extra-decline-note" value={note} maxLength={500} placeholder={t('reason')}
                onChange={(e) => setNote(e.target.value)} style={{ flex: '1 1 200px' }} />
              <button type="button" className="btn btn-primary" data-testid="extra-decline-confirm" {...hint(th('bkExtraDeny'))} disabled={busy || note.trim().length < 3}
                onClick={() => decide(i.extra_id, 'declined')}>{t('declineConfirm')}</button>
              <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setDeclining(null)}>{t('cancel')}</button>
            </div>
          )}
        </div>
      ))}
      {items.some((i) => i.status === 'declined') && <p style={{ margin: 0, fontSize: 13, color: 'rgb(var(--muted))' }}>{t('declinedHint')}</p>}
      {error && <p role="alert" data-testid="extra-approvals-error" style={{ margin: 0, fontSize: 13, color: 'rgb(var(--danger))' }}>{error}</p>}
    </div>
  )
}
