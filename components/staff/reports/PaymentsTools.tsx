'use client'

import { useEffect, useMemo, useState } from 'react'
import { appNow } from '@/lib/time/appNow'
import { useLocale, useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { formatMoney } from '@/lib/booking/pricing'
import { localDay } from '@/lib/vouchers/report'
import { matchStatement, parseStatement, paymentsCsv, type Match, type OpenPayment } from '@/lib/payments/bankImport'
import { hint } from '@/lib/ui/hint'

// Guest payments parts 4 + 5-lite, on Reports (managers and admins):
//  * Bank statement import: upload the bank's CAMT.053 (XML) or CSV export; credits are matched
//    to open payment requests by pro forma or booking number; staff tick and confirm, and each
//    one goes through the normal "Received" route (same e-mails and pushes as by hand).
//  * Accounting export: one CSV per month with every payment received and its tax-invoice state,
//    for the accountant / accounting software (CamperFlow never issues tax invoices).
// Reads are company-scoped under RLS; the statement file never leaves the browser.

const box: React.CSSProperties = { padding: 'var(--space-4)', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }
const muted: React.CSSProperties = { fontSize: 13, color: 'rgb(var(--muted))', margin: 0 }

type Row = Record<string, unknown> & { bookings?: { booking_number?: string; customer_name?: string } | null }

function download(name: string, text: string) {
  const blob = new Blob(['﻿' + text], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url; a.download = name
  document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}

export default function PaymentsTools({ today }: { today?: string } = {}) {
  const t = useTranslations('paymentTools')
  const tHint = useTranslations('hints')
  const lang = useLocale()
  const supabase = useMemo(() => createClient(), [])
  const [companyId, setCompanyId] = useState<string | null>(null)
  const [timeZone, setTimeZone] = useState('UTC')
  const [show, setShow] = useState(false)
  const [month, setMonth] = useState(() => (today ?? appNow().toISOString()).slice(0, 7))
  const [matches, setMatches] = useState<Match[] | null>(null)
  const [picked, setPicked] = useState<Set<number>>(new Set())
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => {
    let alive = true
    void (async () => {
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) return
      const { data: profile } = await supabase.from('staff_profiles').select('company_id, role, can_manage').eq('auth_user_id', user.id).maybeSingle()
      if (!alive || !profile?.company_id || (profile.role !== 'admin' && !profile.can_manage)) return
      const [{ data: s }, { count }] = await Promise.all([
        supabase.from('company_settings').select('payments_enabled, company_timezone').eq('id', profile.company_id).maybeSingle(),
        supabase.from('booking_payments').select('id', { count: 'exact', head: true }).eq('company_id', profile.company_id),
      ])
      if (!alive) return
      setCompanyId(profile.company_id as string)
      setTimeZone((s?.company_timezone as string | null) || 'UTC')
      setShow(Boolean(s?.payments_enabled) || (count ?? 0) > 0)
    })()
    return () => { alive = false }
  }, [supabase])

  if (!companyId || !show) return null

  async function exportMonth() {
    if (!companyId || !/^\d{4}-\d{2}$/.test(month)) return
    setBusy(true); setMsg(null)
    const [y, m] = month.split('-').map(Number)
    // Audit 2026-12-27: the month is the company's month. Fetch a day either side (UTC), then keep the
    // payments whose company day is in the month (00:30 on the 1st belongs to the new month).
    const from = new Date(Date.UTC(y, m - 1, 0)).toISOString().slice(0, 10)
    const to = new Date(Date.UTC(y, m, 2)).toISOString().slice(0, 10)
    const { data, error } = await supabase.from('booking_payments')
      .select('number, kind, method, amount, paid_amount, refunded_amount, currency, paid_at, invoice_status, due_date, bookings(booking_number, customer_name)')
      // 238: a released voucher (cancelled) was never money received.
      .eq('company_id', companyId).gt('paid_amount', 0).neq('status', 'cancelled').gte('paid_at', from).lt('paid_at', to).order('paid_at')
    setBusy(false)
    if (error) { setMsg({ ok: false, text: t('failed') }); return }
    const inMonth = ((data ?? []) as Row[]).filter((r) => r.paid_at && localDay(String(r.paid_at), timeZone).slice(0, 7) === month)
    const rows = inMonth.map((r) => ({
      number: String(r.number), bookingNumber: String(r.bookings?.booking_number ?? ''), customer: String(r.bookings?.customer_name ?? ''),
      kind: String(r.kind), method: String(r.method), amount: Number(r.amount), paid: Number(r.paid_amount), currency: String(r.currency),
      paidAt: (r.paid_at as string | null) ?? null, dueDate: (r.due_date as string | null) ?? null,
      paidDay: r.paid_at ? localDay(String(r.paid_at), timeZone) : null, refunded: Number(r.refunded_amount ?? 0) || null,
      invoice: r.kind === 'deposit' ? 'deposit (no invoice)' : r.invoice_status === 'sent' ? 'sent' : r.invoice_status === 'to_send' ? 'to issue' : '',
    }))
    download(`payments-${month}.csv`, paymentsCsv(rows))
    setMsg({ ok: true, text: t('exported', { count: rows.length }) })
  }

  async function readStatement(file: File) {
    if (!companyId) return
    setMsg(null); setMatches(null)
    if (file.size > 5 * 1024 * 1024) { setMsg({ ok: false, text: t('tooBig') }); return }
    const text = await file.text()
    const entries = parseStatement(text)
    if (!entries.length) { setMsg({ ok: false, text: t('noCredits') }); return }
    const { data } = await supabase.from('booking_payments')
      .select('id, number, amount, paid_amount, currency, due_date, bookings(booking_number)')
      .eq('company_id', companyId).in('status', ['requested', 'partly_paid'])
    const open: OpenPayment[] = ((data ?? []) as Row[]).map((r) => ({
      id: String(r.id), number: String(r.number), bookingNumber: String(r.bookings?.booking_number ?? ''),
      open: Math.round((Number(r.amount) - Number(r.paid_amount)) * 100) / 100, currency: String(r.currency), dueDate: (r.due_date as string | null) ?? null,
    }))
    const m = matchStatement(entries, open)
    setMatches(m)
    setPicked(new Set(m.map((x, i) => (x.payments.length ? i : -1)).filter((i) => i >= 0)))
  }

  async function confirm() {
    if (!matches) return
    setBusy(true); setMsg(null)
    let ok = 0, failed = 0
    for (const i of picked) {
      for (const p of matches[i]?.payments ?? []) {
        const res = await fetch(`/api/staff/payments/${p.id}`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'received', amount: p.amount, method: 'transfer' }),
        }).catch(() => null)
        if (res?.ok) ok++; else failed++
      }
    }
    setBusy(false)
    setMatches(null); setPicked(new Set())
    setMsg({ ok: failed === 0, text: failed ? t('markedSome', { ok, failed }) : t('marked', { count: ok }) })
  }

  return (
    <section className="surface" id="payments-tools" data-testid="payments-tools" style={{ ...box, marginTop: 'var(--space-5)' }}>
      <h2 style={{ margin: 0, fontSize: 17 }}>{t('title')}</h2>

      <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
          {t('month')}
          <input className="input" type="month" value={month} onChange={(e) => setMonth(e.target.value)} data-testid="payments-export-month" />
        </label>
        <button type="button" className="btn" disabled={busy} onClick={exportMonth} data-testid="payments-export" {...hint(tHint('exportPayments'))}>{t('export')}</button>
      </div>
      <p style={muted}>{t('exportHelp')}</p>

      <div style={{ borderTop: '1px solid rgb(var(--border))', paddingTop: 'var(--space-3)', display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
        <label className="btn" style={{ alignSelf: 'flex-start', cursor: 'pointer' }} data-testid="bank-import-label">
          {t('import')}
          <input type="file" accept=".xml,.csv,.txt,text/csv,application/xml,text/xml" hidden data-testid="bank-import-file"
            onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void readStatement(f) }} />
        </label>
        <p style={muted}>{t('importHelp')}</p>
      </div>

      {matches && (
        <div data-testid="bank-matches" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
          {matches.map((m, i) => (
            <label key={i} data-testid="bank-match" data-matched={m.payments.length ? '1' : '0'}
              style={{ display: 'flex', gap: 'var(--space-2)', alignItems: 'flex-start', fontSize: 14, opacity: m.payments.length ? 1 : 0.6 }}>
              <input type="checkbox" disabled={!m.payments.length || busy} checked={picked.has(i)}
                onChange={(e) => setPicked((s) => { const n = new Set(s); if (e.target.checked) n.add(i); else n.delete(i); return n })} />
              <span>
                <strong>{formatMoney(m.entry.amount, m.entry.currency ?? 'EUR', lang)}</strong>{m.entry.date ? ` · ${m.entry.date}` : ''} · <span style={muted}>{m.entry.text.slice(0, 120)}</span>
                <br />
                {m.payments.length
                  ? <span>{t(m.by === 'number' ? 'matchedNumber' : 'matchedBooking', { list: m.payments.map((p) => `${p.number} (${formatMoney(p.amount, m.entry.currency ?? 'EUR', lang)})`).join(', ') })}{m.leftover > 0 ? ` · ${t('leftover', { amount: formatMoney(m.leftover, m.entry.currency ?? 'EUR', lang) })}` : ''}</span>
                  : <span style={muted}>{t('noMatch')}</span>}
              </span>
            </label>
          ))}
          <button type="button" className="btn btn-primary" style={{ alignSelf: 'flex-start' }} disabled={busy || picked.size === 0} onClick={confirm} data-testid="bank-confirm" {...hint(tHint('bankConfirm'))}>
            {t('confirm', { count: picked.size })}
          </button>
        </div>
      )}

      {msg && <p role="status" data-testid="payments-tools-msg" style={{ ...muted, color: msg.ok ? 'rgb(var(--success))' : 'rgb(var(--danger))' }}>{msg.text}</p>}
    </section>
  )
}
