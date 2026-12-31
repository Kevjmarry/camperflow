'use client'

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { useTheme } from '@/contexts/ThemeContext'

// Booking page (migration 239): who is on this booking's cleaning / mechanical job, and when.
// One line per job, e.g. "Cleaning: Anna 10:00, Ben 10:00 (+1 trainee)". Nothing when nobody is on it.

type Row = { job_type: 'cleaning' | 'mechanical'; planned_at: string; status: string; is_trainee: boolean; staff: { name: string | null; email: string | null } | null }

export default function BookingJobClaims({ bookingId, companyId, locale }: { bookingId: string; companyId: string; locale: string }) {
  const t = useTranslations('staffJobs')
  const tz = useTheme().company?.company_timezone || undefined
  const supabase = useMemo(() => createClient(), [])
  const [rows, setRows] = useState<Row[] | null>(null)

  useEffect(() => {
    let off = false
    supabase.from('job_claims')
      .select('job_type, planned_at, status, is_trainee, staff:staff_profiles!job_claims_profile_id_fkey(name, email)')
      .eq('company_id', companyId).eq('booking_id', bookingId).in('status', ['active', 'needs_reply'])
      .order('planned_at')
      .then(({ data }) => { if (!off) setRows((data ?? []) as unknown as Row[]) })
    return () => { off = true }
  }, [supabase, bookingId, companyId])

  if (!rows || rows.length === 0) return null
  const time = (iso: string) => new Intl.DateTimeFormat(locale, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: tz }).format(new Date(iso))
  const line = (type: 'cleaning' | 'mechanical') => {
    const mine = rows.filter((r) => r.job_type === type)
    if (!mine.length) return null
    const people = mine.filter((r) => !r.is_trainee)
      .map((r) => `${r.staff?.name || r.staff?.email || '?'} ${time(r.planned_at)}${r.status === 'needs_reply' ? ` (${t('asked')})` : ''}`).join(', ')
    const trainees = mine.filter((r) => r.is_trainee).length
    return (
      <div key={type} data-testid={`booking-job-${type}`} style={{ fontSize: 14 }}>
        <strong>{t(type === 'mechanical' ? 'typeMechanical' : 'typeCleaning')}:</strong> {people || '–'}
        {trainees > 0 ? ` (${t('plusTrainees', { count: trainees })})` : ''}
      </div>
    )
  }
  return (
    <div data-testid="booking-job-claims" style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: 'var(--space-3) var(--space-4)', border: '1px solid rgb(var(--border))', borderRadius: 'var(--radius)' }}>
      {line('cleaning')}
      {line('mechanical')}
      <Link href={`/${locale}/staff/availability`} style={{ fontSize: 13, color: 'rgb(var(--brand))' }}>{t('openMyJobs')}</Link>
    </div>
  )
}
