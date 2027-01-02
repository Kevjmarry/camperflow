'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { hint } from '@/lib/ui/hint'
import { createClient } from '@/lib/supabase/client'
import { useCanManage } from '@/components/staff/useCanManage'
import { payMoney, payPeriod, parseRate, type JobPayAnswer, type JobPayRow } from '@/lib/staff/jobPay'
import PayPeriodPicker, { type PayRange } from '@/components/staff/jobs/PayPeriodPicker'
import { useConfirm } from '@/components/ui/useConfirm'
import { useTheme } from '@/contexts/ThemeContext'

// Reports → Cleaning pay (migration 240, Kevin 2026-12-31), managers only: per person the counted
// cleanings and mechanical jobs of the period, what they are owed, what was paid and what is still to
// pay. "Mark paid" records a payout (amount, date, period, note); CamperFlow never moves money.
// Rates are set per person on their Team profile.

const box: React.CSSProperties = { padding: 'var(--space-4)', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', marginBottom: 'var(--space-6)' }
const muted: React.CSSProperties = { fontSize: 13, color: 'rgb(var(--muted))', margin: 0 }
const cell: React.CSSProperties = { padding: '6px 8px', borderTop: '1px solid rgb(var(--border))', textAlign: 'left', whiteSpace: 'nowrap', fontSize: 13 }

type Payout = { id: string; profile_id: string; amount: number; paid_on: string; period_from: string; period_to: string; note: string | null }

export default function JobPayReport({ today: companyToday }: { today?: string } = {}) {
  const t = useTranslations('jobPay')
  const th = useTranslations('hints')
  const lang = useLocale()
  const { company } = useTheme()
  const tz = company?.company_timezone || undefined
  const companyId = company?.id
  const canManage = useCanManage()
  const [confirmDialog, askConfirm] = useConfirm()
  const supabase = useMemo(() => createClient(), [])
  const today = companyToday ?? new Date().toISOString().slice(0, 10)
  const [range, setRange] = useState<PayRange>(() => ({ kind: 'month', ...payPeriod('month', today) }))
  const [data, setData] = useState<JobPayAnswer | null>(null)
  const [payouts, setPayouts] = useState<Payout[]>([])
  const [open, setOpen] = useState<string | null>(null)
  const [paying, setPaying] = useState<{ profile: string; amount: string; paidOn: string; note: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [tick, setTick] = useState(0)
  const reload = useCallback(() => setTick((n) => n + 1), [])

  useEffect(() => {
    if (canManage !== true || !companyId) return
    let off = false
    Promise.all([
      supabase.rpc('list_job_pay', { p_from: range.from, p_to: range.to, p_profile: open }),
      supabase.from('staff_payouts').select('id, profile_id, amount, paid_on, period_from, period_to, note')
        .eq('company_id', companyId).gte('period_from', range.from).lte('period_to', range.to).order('paid_on', { ascending: false }).limit(500),
    ]).then(([{ data: res }, { data: pays }]) => {
      if (off) return
      const a = res as (JobPayAnswer & { error?: string }) | null
      setData(a && !a.error && Array.isArray(a.rows) ? a : null)
      setPayouts(((pays ?? []) as Payout[]).map((p) => ({ ...p, amount: Number(p.amount) })))
    })
    return () => { off = true }
  }, [canManage, companyId, supabase, range.from, range.to, open, tick])

  if (canManage !== true || !data) return null
  const money = (n: number) => payMoney(Number(n), data.currency, lang)

  const markPaid = async (row: JobPayRow) => {
    if (!paying) return
    const amount = parseRate(paying.amount)
    if (amount === 'bad' || amount === null || amount <= 0) { setMsg({ ok: false, text: t('badAmount') }); return }
    // Staff step plans B: the person is told about the payment, so ask before it is recorded.
    if (!(await askConfirm(t('markPaidConfirm', { name: row.name ?? '', amount: money(amount) })))) return
    setBusy(true); setMsg(null)
    const { data: me } = await supabase.auth.getUser()
    const { data: prof } = me.user
      ? await supabase.from('staff_profiles').select('company_id').eq('auth_user_id', me.user.id).maybeSingle()
      : { data: null }
    const { error } = prof?.company_id
      ? await supabase.from('staff_payouts').insert({
          company_id: prof.company_id, profile_id: row.profile_id, amount, paid_on: paying.paidOn || today,
          period_from: range.from, period_to: range.to, note: paying.note.trim() || null,
        })
      : { error: { message: 'no company' } }
    setBusy(false)
    if (error) { setMsg({ ok: false, text: t('saveFailed') }); return }
    setPaying(null)
    setMsg({ ok: true, text: t('paidSaved', { name: row.name ?? '' }) })
    reload()
  }

  const removePayout = async (id: string) => {
    if (!(await askConfirm(t('removeConfirm'), { danger: true }))) return
    setBusy(true)
    const { error } = await supabase.from('staff_payouts').delete().eq('id', id)
    setBusy(false)
    if (error) setMsg({ ok: false, text: t('saveFailed') })
    reload()
  }

  return (
    <section className="surface" style={box} data-testid="job-pay-report" id="job-pay-report">
      {confirmDialog}
      <h2 style={{ margin: 0, fontSize: 20 }}>{t('reportTitle')}</h2>
      <p style={muted}>{t('reportHelp')}</p>
      <PayPeriodPicker value={range} onChange={(r) => { setRange(r); setPaying(null) }} today={today} testid="job-pay-period" />
      {msg && <p role="status" data-testid="job-pay-msg" style={{ ...muted, color: msg.ok ? 'rgb(var(--success))' : 'rgb(var(--error))' }}>{msg.text}</p>}
      {data.rows.length === 0 ? (
        <p style={muted} data-testid="job-pay-empty">{t('reportEmpty')}</p>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr>
                {['person', 'cleanings', 'mechanicalJobs', 'owed', 'paid', 'left', 'balanceCol', ''].map((h) => (
                  <th key={h} style={{ ...cell, borderTop: 'none', fontWeight: 600 }}>{h ? t(`col.${h}`) : ''}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.rows.map((r) => (
                <tr key={r.profile_id} data-testid="job-pay-row" data-profile={r.profile_id}>
                  <td style={cell}>
                    <button type="button" className="btn-link" style={{ background: 'none', border: 'none', padding: 0, color: 'rgb(var(--brand))', cursor: 'pointer' }}
                      data-testid="job-pay-open" {...hint(th('stJobPayOpen'))} aria-expanded={open === r.profile_id}
                      onClick={() => setOpen(open === r.profile_id ? null : r.profile_id)}>
                      {r.name ?? '–'}
                    </button>
                    {r.is_trainee && <span style={{ ...muted, marginLeft: 6 }}>{t('trainee')}</span>}
                    {r.per_cleaning == null && r.per_mechanical == null && <span style={{ ...muted, marginLeft: 6 }} data-testid="job-pay-norate">{t('noRate')}</span>}
                  </td>
                  <td style={cell} data-testid="job-pay-cleanings">{r.cleanings}</td>
                  <td style={cell}>{r.mechanical}</td>
                  <td style={cell} data-testid="job-pay-owed">{money(r.owed)}</td>
                  <td style={cell} data-testid="job-pay-paid">{money(r.paid)}</td>
                  <td style={{ ...cell, fontWeight: 600 }} data-testid="job-pay-left">{money(r.left)}</td>
                  <td style={cell}>{money(r.balance)}</td>
                  <td style={cell}>
                    <button type="button" className="btn" disabled={busy} data-testid="job-pay-mark" {...hint(th('stJobPayMark'))}
                      onClick={() => setPaying({ profile: r.profile_id, amount: r.left > 0 ? Number(r.left).toFixed(2) : '', paidOn: today, note: '' })}>
                      {t('markPaid')}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {paying && (() => {
        const row = data.rows.find((r) => r.profile_id === paying.profile)
        if (!row) return null
        return (
          <form data-testid="job-pay-form" onSubmit={(e) => { e.preventDefault(); void markPaid(row) }}
            style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', alignItems: 'flex-end', padding: 'var(--space-3)', border: '1px solid rgb(var(--border))', borderRadius: 'var(--radius)' }}>
            <strong style={{ flexBasis: '100%' }}>{t('markPaidFor', { name: row.name ?? '', from: range.from, to: range.to })}</strong>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
              {t('amount')}
              <input className="input" inputMode="decimal" value={paying.amount} style={{ width: 120 }} data-testid="job-pay-amount"
                onChange={(e) => setPaying({ ...paying, amount: e.target.value })} required />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
              {t('paidOn')}
              <input className="input" type="date" value={paying.paidOn} data-testid="job-pay-date"
                onChange={(e) => setPaying({ ...paying, paidOn: e.target.value })} required />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13, flex: '1 1 200px' }}>
              {t('note')}
              <input className="input" value={paying.note} maxLength={500} data-testid="job-pay-note"
                onChange={(e) => setPaying({ ...paying, note: e.target.value })} />
            </label>
            <button type="submit" className="btn btn-primary" disabled={busy} data-testid="job-pay-save">{t('save')}</button>
            <button type="button" className="btn" onClick={() => setPaying(null)}>{t('cancel')}</button>
          </form>
        )
      })()}

      {open && (
        <div data-testid="job-pay-jobs" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
          <h3 style={{ margin: 0, fontSize: 16 }}>{t('jobsOf', { name: data.rows.find((r) => r.profile_id === open)?.name ?? '' })}</h3>
          {data.jobs.length === 0 ? <p style={muted}>{t('noJobs')}</p> : (
            <ul style={{ margin: 0, paddingLeft: 18, fontSize: 14, display: 'flex', flexDirection: 'column', gap: 4 }}>
              {data.jobs.map((j) => (
                <li key={j.claim_id}>
                  {new Date(j.counted_at).toLocaleDateString(lang, tz ? { timeZone: tz } : undefined)} · {t(`type.${j.job_type}`)} · {j.vehicle_name ?? '–'}
                  {j.booking_number ? ` (${j.booking_number})` : ''} · {money(j.amount)}{j.rate_missing ? ` · ${t('rateMissing')}` : ''}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {payouts.length > 0 && (
        <div data-testid="job-pay-payouts" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
          <h3 style={{ margin: 0, fontSize: 16 }}>{t('payoutsTitle')}</h3>
          <ul style={{ margin: 0, paddingLeft: 18, fontSize: 14, display: 'flex', flexDirection: 'column', gap: 4 }}>
            {payouts.map((p) => (
              <li key={p.id} data-testid="job-pay-payout">
                {new Date(`${p.paid_on}T12:00:00Z`).toLocaleDateString(lang)} · {data.rows.find((r) => r.profile_id === p.profile_id)?.name ?? '–'} · {money(p.amount)}
                {p.note ? ` · ${p.note}` : ''}{' '}
                <button type="button" className="btn" style={{ padding: '2px 8px', fontSize: 12 }} disabled={busy} data-testid="job-pay-payout-delete" {...hint(th('stJobPayRemove'))}
                  onClick={() => void removePayout(p.id)}>{t('remove')}</button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  )
}
