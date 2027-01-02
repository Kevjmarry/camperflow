'use client'

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useLocale, useTranslations } from 'next-intl'
import { hint } from '@/lib/ui/hint'
import { createClient } from '@/lib/supabase/client'
import { useCanManage } from '@/components/staff/useCanManage'

// Usability audit PR 5 (Kevin 2026-12-31): Reports opens with the money jobs: late payments, tax
// invoices to send and deposits to give back, each one tap from its booking. Same rules as the
// Operations to-do list (getOpsTodo); company-scoped reads under RLS.

type Kind = 'late' | 'invoice' | 'refund'
interface Item { key: string; kind: Kind; bookingId: string; bookingNumber: string | null; customer: string | null; payment: string | null }
interface BookingRow { id: string; booking_number: string | null; customer_name: string | null; status: string }
interface PayRow {
  id: string; number: string | null; status: string; due_date: string | null; invoice_status: string | null; refund_status: string | null
  bookings: BookingRow | BookingRow[] | null
}

export default function MoneyToDo({ today }: { today?: string }) {
  const t = useTranslations('reports.moneyToDo')
  const th = useTranslations('hints')
  const locale = useLocale()
  const canManage = useCanManage()
  const supabase = useMemo(() => createClient(), [])
  const [items, setItems] = useState<Item[] | null>(null)

  useEffect(() => {
    if (canManage !== true) return
    let alive = true
    ;(async () => {
      const { data: { user } } = await supabase.auth.getUser()
      const { data: profile } = user
        ? await supabase.from('staff_profiles').select('company_id').eq('auth_user_id', user.id).maybeSingle()
        : { data: null }
      const companyId = profile?.company_id as string | undefined
      if (!companyId) { if (alive) setItems([]); return }
      const day = today ?? new Date().toISOString().slice(0, 10)
      const { data } = await supabase.from('booking_payments')
        .select('id, number, status, due_date, invoice_status, refund_status, bookings(id, booking_number, customer_name, status)')
        .eq('company_id', companyId)
        .or('status.in.(requested,partly_paid),invoice_status.eq.to_send,refund_status.eq.to_refund')
        .limit(500)
      const out: Item[] = []
      for (const p of (data ?? []) as PayRow[]) {
        const b = Array.isArray(p.bookings) ? p.bookings[0] : p.bookings
        if (!b || b.status === 'blocked') continue
        const base = { bookingId: b.id, bookingNumber: b.booking_number, customer: b.customer_name, payment: p.number }
        if ((p.status === 'requested' || p.status === 'partly_paid') && b.status !== 'cancelled' && p.due_date && p.due_date < day) out.push({ key: `late:${p.id}`, kind: 'late', ...base })
        if (p.invoice_status === 'to_send' && p.status !== 'cancelled') out.push({ key: `invoice:${p.id}`, kind: 'invoice', ...base })
        if (p.refund_status === 'to_refund') out.push({ key: `refund:${p.id}`, kind: 'refund', ...base })
      }
      if (alive) setItems(out)
    })()
    return () => { alive = false }
  }, [canManage, supabase, today])

  if (canManage !== true) return null
  const groups: Kind[] = ['late', 'invoice', 'refund']

  return (
    <section className="surface" id="reports-money-todo" data-testid="money-todo" data-loaded={items ? 'true' : 'false'}
      style={{ padding: 'var(--space-4)', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', marginBottom: 'var(--space-5)' }}>
      <h2 style={{ margin: 0, fontSize: 17 }}>{t('title')}</h2>
      {!items ? (
        <p style={{ margin: 0, fontSize: 13, color: 'rgb(var(--muted))' }}>{t('loading')}</p>
      ) : items.length === 0 ? (
        <p style={{ margin: 0, fontSize: 14, color: 'rgb(var(--muted))' }} data-testid="money-todo-none">{t('none')}</p>
      ) : (
        groups.map((k) => {
          const list = items.filter((i) => i.kind === k)
          if (!list.length) return null
          return (
            <details key={k} data-testid={`money-todo-${k}`}>
              <summary style={{ cursor: 'pointer', fontSize: 14, fontWeight: 600 }}>{t(k, { n: list.length })}</summary>
              <ul style={{ margin: 'var(--space-2) 0 0', paddingLeft: '1.2em', display: 'flex', flexDirection: 'column', gap: 4, fontSize: 14 }}>
                {list.slice(0, 50).map((i) => (
                  <li key={i.key}>
                    <Link href={`/${locale}/staff/bookings/${i.bookingId}#booking-payments`} {...hint(th('stMoneyBooking'))} style={{ color: 'rgb(var(--brand))' }}>
                      {i.bookingNumber ?? '—'}
                    </Link>
                    {i.customer ? ` · ${i.customer}` : ''}{i.payment ? ` · ${i.payment}` : ''}
                  </li>
                ))}
              </ul>
            </details>
          )
        })
      )}
    </section>
  )
}
