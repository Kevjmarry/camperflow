'use client'

import Link from 'next/link'
import { useParams } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { hint } from '@/lib/ui/hint'
import type { OpsMissedHandover } from '@/lib/staff/operations/getOpsMissedHandovers'

interface Props {
  rows: OpsMissedHandover[]
  companyTimezone?: string
}

/** "Missed handovers": pickup day over, handover not completed. Hidden when empty. */
export default function OperationsMissedHandovers({ rows, companyTimezone }: Props) {
  const { locale } = useParams<{ locale: string }>()
  const t = useTranslations('staff.operations.missedHandovers')
  const th = useTranslations('hints')

  if (rows.length === 0) return null

  const fmt = (iso: string) =>
    new Date(iso).toLocaleString(locale, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      ...(companyTimezone && { timeZone: companyTimezone }),
    })

  return (
    <div
      className="surface"
      data-testid="ops-missed-handovers"
      style={{ padding: 'var(--space-6)', border: '1.5px solid rgb(var(--danger))' }}
    >
      <h2 style={{ fontSize: '18px', fontWeight: 600, margin: 0, color: 'rgb(var(--danger))' }}>
        {t('title', { count: rows.length })}
      </h2>
      <p style={{ margin: '6px 0 var(--space-4)', fontSize: '13px', color: 'rgb(var(--muted))' }}>{t('subtitle')}</p>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
        {rows.map((r) => (
          <div
            key={r.id}
            data-testid={`missed-handover-${r.id}`}
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 'var(--space-3)',
              padding: 'var(--space-3)',
              border: '1px solid rgb(var(--border))',
              borderRadius: 'var(--radius)',
            }}
          >
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 600, color: 'rgb(var(--text))' }}>{r.vehicleName}</div>
              <div style={{ fontSize: '13px', color: 'rgb(var(--muted))' }}>
                {r.customerName} · {r.bookingNumber}
              </div>
              <div style={{ fontSize: '13px', color: 'rgb(var(--danger))', marginTop: '2px' }}>
                {t('pickupWas', { date: fmt(r.pickupAt) })}
              </div>
            </div>
            <Link
              href={
                r.checklistInstanceId
                  ? `/${locale}/staff/checklists/${r.checklistInstanceId}?from=booking`
                  : `/${locale}/staff/bookings/${r.id}`
              }
              className="btn btn-primary"
              data-testid={`missed-handover-catch-up-${r.id}`}
              {...hint(th(r.checklistInstanceId ? 'opsCatchUp' : 'opsViewBooking'))}
              style={{ whiteSpace: 'nowrap' }}
            >
              {r.checklistInstanceId ? t('catchUp') : t('openBooking')}
            </Link>
          </div>
        ))}
      </div>
    </div>
  )
}
