'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useLocale, useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { formatMoney, localName, type I18n } from '@/lib/booking/pricing'
import { hint } from '@/lib/ui/hint'

// Guest portal PR 3 (migration 121): guests' add-on requests. On a booking: that booking's waiting
// request (and the last decision). In the Requests inbox: every waiting request of the company.
// Managers approve (the extras are added to the booking with today's prices) or decline with a
// reason. Reads under RLS, scoped to the company.

interface Row {
  id: string; booking_id: string; status: 'pending' | 'approved' | 'declined' | 'cancelled'
  extras: Record<string, number>; package_id: string | null; estimate: number | null; currency: string | null
  guest_note: string | null; decline_reason: string | null; created_at: string; decided_at: string | null
  bookings: { booking_number: string | null; customer_name: string | null } | null
}

export default function AddonRequestsList({ companyId, bookingId, canDecide, onChanged }: {
  companyId: string; bookingId?: string; canDecide: boolean; onChanged?: () => void
}) {
  const t = useTranslations('addonRequests')
  const th = useTranslations('hints')
  const locale = useLocale()
  const supabase = useMemo(() => createClient(), [])
  const [rows, setRows] = useState<Row[]>([])
  const [names, setNames] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState<string | null>(null)
  const [declining, setDeclining] = useState<string | null>(null)
  const [reason, setReason] = useState('')
  const [msg, setMsg] = useState<{ id: string; ok: boolean; text: string } | null>(null)

  const load = useCallback(async () => {
    let q = supabase.from('booking_addon_requests')
      .select('id, booking_id, status, extras, package_id, estimate, currency, guest_note, decline_reason, created_at, decided_at, bookings(booking_number, customer_name)')
      .eq('company_id', companyId).order('created_at', { ascending: false })
    q = bookingId ? q.eq('booking_id', bookingId).in('status', ['pending', 'approved', 'declined']).limit(1) : q.eq('status', 'pending').limit(100)
    const [{ data }, { data: extras }, { data: packages }] = await Promise.all([
      q,
      supabase.from('extras').select('id, name, name_i18n').eq('company_id', companyId),
      supabase.from('booking_charges').select('id, name_i18n').eq('company_id', companyId).eq('kind', 'package'),
    ])
    const n: Record<string, string> = {}
    for (const x of extras ?? []) n[x.id as string] = localName(x.name_i18n as I18n | null, locale) || (x.name as string) || (x.id as string)
    for (const p of packages ?? []) n[p.id as string] = localName(p.name_i18n as I18n | null, locale) || t('package')
    setNames(n)
    setRows((data ?? []) as unknown as Row[])
  }, [supabase, companyId, bookingId, locale, t])
  useEffect(() => { Promise.resolve().then(load) }, [load])

  const decide = async (r: Row, action: 'approve' | 'decline') => {
    setBusy(r.id); setMsg(null)
    const res = await fetch(`/api/staff/bookings/${r.booking_id}/addon-requests`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestId: r.id, action, reason: action === 'decline' ? reason : undefined }),
    })
    const j = (await res.json().catch(() => ({}))) as { error?: string; unavailable?: { extra_id: string }[] }
    setBusy(null)
    if (!res.ok) {
      const code = j.error && t.has(`errors.${j.error}`) ? j.error : 'generic'
      const extra = j.unavailable?.length ? ` (${j.unavailable.map((u) => names[u.extra_id] ?? u.extra_id).join(', ')})` : ''
      setMsg({ id: r.id, ok: false, text: t(`errors.${code}`) + extra })
      return
    }
    setDeclining(null); setReason('')
    setMsg({ id: r.id, ok: true, text: action === 'approve' ? t('approved') : t('declined') })
    await load()
    onChanged?.()
  }

  if (rows.length === 0) return null

  return (
    <div className="surface" data-testid="addon-requests" style={{ padding: 'var(--space-5)', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
      <h3 style={{ fontSize: '14px', fontWeight: 600, color: 'rgb(var(--muted))', margin: 0, textTransform: 'uppercase', letterSpacing: '0.05em' }}>{t('title')}</h3>
      {rows.map((r) => (
        <div key={r.id} data-testid="addon-request" data-status={r.status} data-id={r.id}
          style={{ border: '1px solid rgb(var(--border))', borderRadius: 'var(--radius)', padding: 'var(--space-3)', display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--space-2)', flexWrap: 'wrap', fontSize: 14 }}>
            {!bookingId && r.bookings?.booking_number ? (
              <Link href={`/${locale}/staff/bookings/${r.booking_id}`} data-testid="addon-request-booking" {...hint(th('opsViewBooking'))}>{r.bookings.booking_number}{r.bookings.customer_name ? ` · ${r.bookings.customer_name}` : ''}</Link>
            ) : <span />}
            <span data-testid="addon-request-status" style={{ fontWeight: 600 }}>{t(`status.${r.status}`)}</span>
          </div>
          <ul style={{ margin: 0, paddingLeft: 'var(--space-5)', fontSize: 14 }} data-testid="addon-request-items">
            {r.package_id && <li>{t('addPackage', { name: names[r.package_id] ?? t('package') })}</li>}
            {Object.entries(r.extras ?? {}).map(([id, n]) => <li key={id}>{t('wantQty', { name: names[id] ?? id, qty: n })}</li>)}
          </ul>
          {r.estimate != null && r.currency && <span style={{ fontSize: 13, color: 'rgb(var(--muted))' }}>{t('estimate', { amount: formatMoney(Number(r.estimate), r.currency, locale) })}</span>}
          {r.guest_note && <span style={{ fontSize: 13, whiteSpace: 'pre-wrap' }} data-testid="addon-request-note">“{r.guest_note}”</span>}
          {r.status === 'declined' && r.decline_reason && <span style={{ fontSize: 13, color: 'rgb(var(--danger))' }}>{r.decline_reason}</span>}
          {r.status === 'pending' && canDecide && (
            declining === r.id ? (
              <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', alignItems: 'center' }}>
                <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder={t('reason')} maxLength={500}
                  data-testid="addon-decline-reason" style={{ flex: 1, minWidth: 200 }} />
                <button type="button" className="btn btn-primary" disabled={busy === r.id || reason.trim().length < 3} data-testid="addon-decline-confirm" {...hint(th('addonDecline'))} onClick={() => decide(r, 'decline')}>{t('decline')}</button>
                <button type="button" className="btn btn-secondary" disabled={busy === r.id} onClick={() => { setDeclining(null); setReason('') }}>{t('back')}</button>
              </div>
            ) : (
              <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
                <button type="button" className="btn btn-primary" disabled={busy === r.id} data-testid="addon-approve" {...hint(th('addonApprove'))} onClick={() => decide(r, 'approve')}>{t('approve')}</button>
                <button type="button" className="btn btn-secondary" disabled={busy === r.id} data-testid="addon-decline" {...hint(th('addonDecline'))} onClick={() => { setDeclining(r.id); setReason('') }}>{t('decline')}</button>
              </div>
            )
          )}
          {r.status === 'pending' && !canDecide && <span style={{ fontSize: 13, color: 'rgb(var(--muted))' }}>{t('managersOnly')}</span>}
          {msg?.id === r.id && <span role="status" data-testid="addon-request-msg" data-ok={msg.ok ? 'true' : 'false'} style={{ fontSize: 13, color: msg.ok ? 'rgb(var(--success))' : 'rgb(var(--danger))' }}>{msg.text}</span>}
        </div>
      ))}
    </div>
  )
}
