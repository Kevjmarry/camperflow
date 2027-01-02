'use client'

import Link from 'next/link'
import { useParams } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { hint } from '@/lib/ui/hint'
import type { OpsTodoItem } from '@/lib/staff/operations/getOpsTodo'
import { OPS_TODO_COUNT_KINDS } from '@/lib/staff/operations/opsTodoKinds'

// Operations "To do" (Kevin 2026-12-29): what is waiting on staff across all bookings, most urgent
// first. Each line opens the booking at the box that does the work (or the Requests inbox).

const URGENT = new Set(['late', 'contract'])

export default function OperationsTodo({ items }: { items: OpsTodoItem[] }) {
  const { locale } = useParams<{ locale: string }>()
  const t = useTranslations('staff.operations.todo')
  const th = useTranslations('hints')

  const when = (it: OpsTodoItem) => {
    if (it.kind === 'late') return t('daysLate', { count: it.daysLate ?? 0 })
    if (it.pickupIn == null) return null
    if (it.pickupIn <= 0) return t('pickupToday')
    if (it.pickupIn === 1) return t('pickupTomorrow')
    return t('pickupIn', { count: it.pickupIn })
  }

  const officeCount = items.filter((it) => !OPS_TODO_COUNT_KINDS.includes(it.kind)).length

  return (
    <section className="ops-section-card" data-testid="ops-todo" data-count={items.length} aria-labelledby="ops-todo-title">
      <h2 id="ops-todo-title" style={{ margin: '0 0 var(--space-3)', fontSize: '13px', fontWeight: 600, color: 'rgb(var(--text))' }}>
        {/* Same count as "office jobs" on Today: new requests are counted on their own line. */}
        {t('title')}{officeCount > 0 ? ` (${officeCount})` : ''}
      </h2>
      {items.length === 0 ? (
        <p data-testid="ops-todo-empty" style={{ margin: 0, fontSize: '13px', color: 'rgb(var(--muted))' }}>{t('empty')}</p>
      ) : (
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '6px' }}>
          {items.map((it) => {
            const href = it.bookingId
              ? `/${locale}/staff/bookings/${it.bookingId}${it.section ? `#${it.section}` : ''}`
              : `/${locale}/staff/${it.path ?? 'requests'}`
            const urgent = URGENT.has(it.kind)
            const w = when(it)
            const who = [it.bookingNumber, it.customerName].filter(Boolean).join(' · ')
            return (
              <li key={it.key}>
                <Link href={href} data-testid={`ops-todo-${it.kind}`} data-booking={it.bookingId ?? ''} {...hint(th('opsTodoRow'))}
                  style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 'var(--space-2) var(--space-4)', flexWrap: 'wrap',
                    padding: '8px var(--space-3)', background: 'rgb(var(--surface))', borderRadius: 'var(--radius)', textDecoration: 'none',
                    border: urgent ? '1.5px solid rgb(var(--danger))' : '1px solid rgb(var(--border))', minWidth: 0 }}>
                  <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                    <span style={{ fontSize: '13px', fontWeight: 600, color: 'rgb(var(--text))', overflowWrap: 'anywhere' }}>
                      {t(`kind.${it.kind}`, { count: it.count ?? 0, number: it.paymentNumber ?? '' })}
                    </span>
                    {who && <span style={{ fontSize: '12px', color: 'rgb(var(--muted))', overflowWrap: 'anywhere' }}>{who}</span>}
                  </span>
                  {w && (
                    <span style={{ fontSize: '12px', fontWeight: 500, whiteSpace: 'nowrap', color: urgent ? 'rgb(var(--danger))' : 'rgb(var(--text))' }}>{w}</span>
                  )}
                </Link>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
