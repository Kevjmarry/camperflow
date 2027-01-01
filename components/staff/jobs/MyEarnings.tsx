'use client'

import { useEffect, useMemo, useState } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { appNow } from '@/lib/time/appNow'
import { useTheme } from '@/contexts/ThemeContext'
import { payMoney, payPeriod, type JobPayAnswer } from '@/lib/staff/jobPay'
import PayPeriodPicker, { type PayRange } from './PayPeriodPicker'

// My earnings on My jobs (migration 240): the signed-in person's counted jobs, what they are owed,
// what was paid and what is still to pay. Only their own (list_job_pay checks it). Hidden for people
// with no pay rate, no counted job and nothing owed (e.g. office staff).

const card: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', padding: 'var(--space-4)', border: '1px solid rgb(var(--border))', borderRadius: '12px', minWidth: 0 }
const tile: React.CSSProperties = { border: '1px solid rgb(var(--border))', borderRadius: 'var(--radius)', padding: 'var(--space-3)', display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }
const muted: React.CSSProperties = { margin: 0, color: 'rgb(var(--muted))', fontSize: 13 }

// showEmpty (My pay page): a line instead of nothing for someone with no pay yet.
export default function MyEarnings({ showEmpty = false }: { showEmpty?: boolean } = {}) {
  const t = useTranslations('jobPay')
  const lang = useLocale()
  const tz = useTheme().company?.company_timezone || undefined
  const supabase = useMemo(() => createClient(), [])
  // Real clock on the first render (like the server); the company clock right after mounting.
  const [today, setToday] = useState(() => new Date().toISOString().slice(0, 10))
  const [range, setRange] = useState<PayRange>(() => ({ kind: 'month', ...payPeriod('month', new Date().toISOString().slice(0, 10)) }))
  useEffect(() => {
    const id = window.setTimeout(() => {
      const d = appNow().toLocaleDateString('en-CA', tz ? { timeZone: tz } : undefined)
      setToday(d)
      setRange({ kind: 'month', ...payPeriod('month', d) })
    }, 0)
    return () => window.clearTimeout(id)
  }, [tz])
  const [data, setData] = useState<JobPayAnswer | null>(null)
  // Staff step plans B: the payments recorded to me (date, amount, note), newest first.
  const companyId = useTheme().company?.id
  const [payouts, setPayouts] = useState<{ id: string; amount: number; paid_on: string; note: string | null }[]>([])
  const myId = data?.rows.find((r) => r.mine)?.profile_id ?? null
  useEffect(() => {
    if (!companyId || !myId) return
    let off = false
    supabase.from('staff_payouts').select('id, amount, paid_on, note').eq('company_id', companyId).eq('profile_id', myId)
      .order('paid_on', { ascending: false }).limit(24).then(({ data: rows }) => {
        if (!off) setPayouts(((rows ?? []) as { id: string; amount: number; paid_on: string; note: string | null }[]).map((r) => ({ ...r, amount: Number(r.amount) })))
      })
    return () => { off = true }
  }, [supabase, companyId, myId])

  useEffect(() => {
    let off = false
    supabase.rpc('list_job_pay', { p_from: range.from, p_to: range.to, p_profile: null }).then(({ data: res }) => {
      if (off) return
      const a = res as (JobPayAnswer & { error?: string }) | null
      setData(a && !a.error && Array.isArray(a.rows) ? a : null)
    })
    return () => { off = true }
  }, [supabase, range.from, range.to])

  const mine = data?.rows.find((r) => r.mine)
  const hasPay = !!mine && (mine.per_cleaning != null || mine.per_mechanical != null || mine.cleanings + mine.mechanical > 0 || mine.balance !== 0 || (data?.jobs.length ?? 0) > 0)
  if (!data || !mine || !hasPay) {
    return showEmpty && data ? <p data-testid="my-earnings-none" style={muted}>{t('myNone')}</p> : null
  }
  const money = (n: number) => payMoney(Number(n), data.currency, lang)

  return (
    <section style={card} data-testid="my-earnings">
      <h2 style={{ margin: 0, fontSize: 18 }}>{t('myTitle')}</h2>
      <p style={muted}>{t('myHelp')}</p>
      <PayPeriodPicker value={range} onChange={setRange} today={today} testid="my-earnings-period" />
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 'var(--space-2)' }}>
        <div style={tile}><span style={muted}>{t('jobs')}</span><strong data-testid="my-earnings-jobs">{mine.cleanings + mine.mechanical}</strong></div>
        <div style={tile}><span style={muted}>{t('owed')}</span><strong data-testid="my-earnings-owed">{money(mine.owed)}</strong></div>
        <div style={tile}><span style={muted}>{t('paid')}</span><strong data-testid="my-earnings-paid">{money(mine.paid)}</strong></div>
        <div style={tile}><span style={muted}>{t('left')}</span><strong data-testid="my-earnings-left">{money(mine.left)}</strong></div>
      </div>
      <p style={muted} data-testid="my-earnings-balance">{t('balance', { amount: money(mine.balance) })}</p>
      {data.jobs.length > 0 ? (
        <ul style={{ margin: 0, paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 4, fontSize: 14 }} data-testid="my-earnings-list">
          {data.jobs.map((j) => (
            <li key={j.claim_id}>
              {new Date(j.counted_at).toLocaleDateString(lang, tz ? { timeZone: tz } : undefined)} · {t(`type.${j.job_type}`)} · {j.vehicle_name ?? '–'}
              {j.booking_number ? ` (${j.booking_number})` : ''} · {money(j.amount)}{j.rate_missing ? ` · ${t('rateMissing')}` : ''}
            </li>
          ))}
        </ul>
      ) : (
        <p style={muted}>{t('noJobs')}</p>
      )}
      <h3 style={{ margin: 0, fontSize: 16 }}>{t('myPayoutsTitle')}</h3>
      {payouts.length > 0 ? (
        <ul style={{ margin: 0, paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 4, fontSize: 14 }} data-testid="my-earnings-payouts">
          {payouts.map((p) => (
            <li key={p.id} data-testid="my-earnings-payout">
              {new Date(`${p.paid_on}T00:00:00Z`).toLocaleDateString(lang, { timeZone: 'UTC' })} · {money(p.amount)}{p.note ? ` · ${p.note}` : ''}
            </li>
          ))}
        </ul>
      ) : (
        <p style={muted} data-testid="my-earnings-payouts-none">{t('myPayoutsNone')}</p>
      )}
    </section>
  )
}
