'use client'

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import type { ReportKind } from '@/lib/guest/reports'

// Guest portal PR 5 (migration 123): open guest reports on the Requests page, each linking to its
// booking (where staff handle it). Scoped to the company. Hidden when nothing is open.

interface Row { id: string; kind: ReportKind; booking_id: string; created_at: string; bookings: { booking_number: string | null } | null }

export default function GuestReportsInbox({ companyId, locale }: { companyId: string; locale: string }) {
  const t = useTranslations('guestReports')
  const supabase = useMemo(() => createClient(), [])
  const [rows, setRows] = useState<Row[]>([])

  useEffect(() => {
    let alive = true
    supabase.from('guest_reports').select('id, kind, booking_id, created_at, bookings(booking_number)')
      .eq('company_id', companyId).eq('status', 'open').order('created_at', { ascending: false }).limit(50)
      .then(({ data }) => { if (alive) setRows((data ?? []) as unknown as Row[]) })
    return () => { alive = false }
  }, [supabase, companyId])

  if (rows.length === 0) return null
  return (
    <div className="surface" data-testid="guest-reports-inbox" data-count={rows.length}
      style={{ padding: 'var(--space-4)', display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
      <strong>{t('inboxTitle', { count: rows.length })}</strong>
      {rows.map((r) => (
        <Link key={r.id} href={`/${locale}/staff/bookings/${r.booking_id}`} data-testid="guest-reports-inbox-item"
          style={{ fontSize: 14, color: 'rgb(var(--brand))' }}>
          {t(`kinds.${r.kind}`)} · {r.bookings?.booking_number ?? '–'} · {new Date(r.created_at).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' })}
        </Link>
      ))}
    </div>
  )
}
