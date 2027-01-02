'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { appNow } from '@/lib/time/appNow'
import { useLocale, useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { formatMoney } from '@/lib/booking/pricing'
import { buildVoucherReport, localDay, vouchersSoldCsv, vouchersUsedCsv, type Money, type ReportUse, type ReportVoucher } from '@/lib/vouchers/report'
import { hint } from '@/lib/ui/hint'

// Gift vouchers V3, on Reports (managers and admins): totals for a period, what the company still
// owes on valid vouchers, and two CSV files for the accountant (vouchers sold, vouchers used).
// Shown when vouchers are switched on or the company has any. Company-scoped reads under RLS.

const box: React.CSSProperties = { padding: 'var(--space-4)', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }
const muted: React.CSSProperties = { fontSize: 13, color: 'rgb(var(--muted))', margin: 0 }
const tile: React.CSSProperties = { border: '1px solid rgb(var(--border))', borderRadius: 'var(--radius)', padding: 'var(--space-3)', display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }
const cell: React.CSSProperties = { padding: '6px 8px', borderTop: '1px solid rgb(var(--border))', textAlign: 'left', whiteSpace: 'nowrap', fontSize: 13 }

type Row = Record<string, unknown>
type One<T> = T | T[] | null | undefined
const one = <T,>(x: One<T>): T | null => (Array.isArray(x) ? x[0] ?? null : x ?? null)

function download(name: string, text: string) {
  const blob = new Blob(['﻿' + text], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url; a.download = name
  document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}

const todayIso = () => appNow().toLocaleDateString('en-CA')

export default function VouchersReport({ today: companyToday }: { today?: string } = {}) {
  const t = useTranslations('voucherReport')
  const tHint = useTranslations('hints')
  const tv = useTranslations('vouchers')
  const lang = useLocale()
  const supabase = useMemo(() => createClient(), [])
  const [companyId, setCompanyId] = useState<string | null>(null)
  const [show, setShow] = useState(false)
  // The demo opens on its demo year; the period still runs to the real today so new sales show.
  const startDay = companyToday ?? todayIso()
  const [from, setFrom] = useState(`${startDay.slice(0, 4)}-01-01`)
  // The real date here, not the company clock (frozen on the demo), or today's sales drop out.
  const [to, setTo] = useState(() => { const real = new Date().toLocaleDateString('en-CA'); return real > startDay ? real : startDay })
  const [vouchers, setVouchers] = useState<ReportVoucher[]>([])
  const [uses, setUses] = useState<ReportUse[]>([])
  const [loaded, setLoaded] = useState(false)
  const [failed, setFailed] = useState(false)

  const load = useCallback(async (company: string, timeZone: string) => {
    // Audit 2026-12-27: periods are company days (a voucher sold at 00:30 on the 1st belongs to the 1st).
    const day = (ts: string) => localDay(ts, timeZone)
    const [{ data: vs, error: e1 }, { data: ps, error: e2 }] = await Promise.all([
      supabase.from('vouchers')
        .select('id, number, amount, currency, status, buyer_name, recipient_name, created_at, paid_at, paid_method, vat_mode, invoice_status, expires_at, source')
        .eq('company_id', company).order('created_at', { ascending: false }).limit(5000),
      supabase.from('booking_payments')
        .select('id, voucher_id, amount, currency, paid_at, created_at, invoice_status, bookings(booking_number, customer_name), vouchers(number)')
        .eq('company_id', company).eq('kind', 'voucher').neq('status', 'cancelled').order('created_at', { ascending: false }).limit(5000),
    ])
    if (e1 || e2) { setFailed(true); setLoaded(true); return }
    setVouchers(((vs ?? []) as Row[]).map((v) => ({
      id: String(v.id), number: String(v.number), amount: Number(v.amount), currency: String(v.currency), status: String(v.status),
      buyerName: String(v.buyer_name ?? ''), recipientName: (v.recipient_name as string | null) ?? null, createdAt: day(String(v.created_at)),
      paidAt: v.paid_at ? day(String(v.paid_at)) : null, paidMethod: (v.paid_method as string | null) ?? null, vatMode: (v.vat_mode as string | null) ?? null,
      invoiceStatus: (v.invoice_status as string | null) ?? null, expiresAt: (v.expires_at as string | null) ?? null, source: (v.source as string | null) ?? null,
    })))
    setUses(((ps ?? []) as Row[]).map((p) => {
      const b = one(p.bookings as One<{ booking_number?: string; customer_name?: string }>)
      const v = one(p.vouchers as One<{ number?: string }>)
      return {
        id: String(p.id), voucherId: String(p.voucher_id), voucherNumber: String(v?.number ?? ''),
        bookingNumber: String(b?.booking_number ?? ''), customer: String(b?.customer_name ?? ''),
        amount: Number(p.amount), currency: String(p.currency), date: day(String(p.paid_at ?? p.created_at)),
        invoiceStatus: (p.invoice_status as string | null) ?? null,
      }
    }))
    setLoaded(true)
  }, [supabase])

  useEffect(() => {
    let alive = true
    void (async () => {
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) return
      const { data: profile } = await supabase.from('staff_profiles').select('company_id, role, can_manage').eq('auth_user_id', user.id).maybeSingle()
      if (!alive || !profile?.company_id || (profile.role !== 'admin' && !profile.can_manage)) return
      const company = profile.company_id as string
      const [{ data: s }, { count }] = await Promise.all([
        supabase.from('company_settings').select('vouchers_enabled, company_timezone').eq('id', company).maybeSingle(),
        supabase.from('vouchers').select('id', { count: 'exact', head: true }).eq('company_id', company),
      ])
      if (!alive) return
      if (!s?.vouchers_enabled && !(count ?? 0)) return
      setCompanyId(company)
      setShow(true)
      const tz = (s?.company_timezone as string | null) || 'UTC'
      // The real today in the company's time zone (just after midnight there it's already tomorrow).
      let realToday = ''
      try { realToday = new Date().toLocaleDateString('en-CA', { timeZone: tz }) } catch { /* unknown zone: keep the default */ }
      if (realToday) setTo((cur) => (realToday > cur ? realToday : cur))
      await load(company, tz)
    })()
    return () => { alive = false }
  }, [supabase, load])

  const valid = /^\d{4}-\d{2}-\d{2}$/.test(from) && /^\d{4}-\d{2}-\d{2}$/.test(to) && from <= to
  const today = companyToday ?? todayIso()
  const rep = useMemo(() => buildVoucherReport(vouchers, uses, valid ? from : '9999-12-31', valid ? to : '0000-01-01', today), [vouchers, uses, from, to, valid, today])

  if (!companyId || !show) return null

  const fmt = (m: Money) => {
    const keys = Object.keys(m)
    return keys.length ? keys.map((c) => formatMoney(m[c], c, lang)).join(' + ') : formatMoney(0, 'EUR', lang)
  }
  const sum = (m: Money) => Object.values(m).reduce((a, b) => a + b, 0).toFixed(2)
  const tiles: { key: 'sold' | 'paid' | 'used' | 'expired' | 'waiting' | 'owed'; now?: boolean }[] = [
    { key: 'sold' }, { key: 'paid' }, { key: 'used' }, { key: 'expired' }, { key: 'waiting', now: true }, { key: 'owed', now: true },
  ]
  const inRange = (d: string | null) => !!d && d.slice(0, 10) >= from && d.slice(0, 10) <= to
  const soldRows = valid ? vouchers.filter((v) => inRange(v.createdAt)) : []
  const usedRows = valid ? uses.filter((u) => inRange(u.date)) : []

  return (
    <section className="surface" data-testid="vouchers-report" data-loaded={loaded ? 'true' : 'false'} style={{ ...box, marginTop: 'var(--space-5)' }}>
      <h2 style={{ margin: 0, fontSize: 17 }}>{t('title')}</h2>

      <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
          {t('from')}
          <input className="input" type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} data-testid="vr-from" data-date-range="vouchers-report" />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
          {t('to')}
          <input className="input" type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} data-testid="vr-to" data-date-range="vouchers-report" />
        </label>
      </div>

      {failed && <p role="alert" style={{ ...muted, color: 'rgb(var(--danger))' }}>{t('failed')}</p>}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 'var(--space-2)' }}>
        {tiles.map(({ key, now }) => (
          <div key={key} style={tile} data-testid={`vr-${key}`} data-count={rep[key].count} data-amount={sum(rep[key].money)}>
            <span style={muted}>{t(`tiles.${key}`)}{now ? ` · ${t('now')}` : ''}</span>
            <strong style={{ fontSize: 18, overflowWrap: 'anywhere' }}>{fmt(rep[key].money)}</strong>
            <span style={muted}>{t('count', { count: rep[key].count })}</span>
          </div>
        ))}
      </div>
      <p style={muted}>{t('owedHelp')}</p>

      <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
        <button type="button" className="btn" disabled={!valid || !loaded} data-testid="vr-export-sold" {...hint(tHint('exportVouchersSold'))}
          onClick={() => download(`vouchers-sold-${from}-${to}.csv`, vouchersSoldCsv(vouchers, rep, from, to))}>{t('exportSold')}</button>
        <button type="button" className="btn" disabled={!valid || !loaded} data-testid="vr-export-used" {...hint(tHint('exportVouchersUsed'))}
          onClick={() => download(`vouchers-used-${from}-${to}.csv`, vouchersUsedCsv(uses, vouchers, from, to))}>{t('exportUsed')}</button>
      </div>
      <p style={muted}>{t('exportHelp')}</p>

      <h3 style={{ margin: 0, fontSize: 15 }}>{t('soldTitle')}</h3>
      {soldRows.length ? (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ borderCollapse: 'collapse', width: '100%' }}>
            <thead><tr>{['number', 'date', 'buyer', 'amount', 'state', 'left'].map((h) => <th key={h} style={{ ...cell, borderTop: 'none', color: 'rgb(var(--muted))', fontWeight: 500 }}>{t(`col.${h}`)}</th>)}</tr></thead>
            <tbody>
              {soldRows.slice(0, 50).map((v) => (
                <tr key={v.id} data-testid="vr-sold-row" data-number={v.number}>
                  <td style={cell}>{v.number}</td>
                  <td style={cell}>{v.createdAt.slice(0, 10)}</td>
                  <td style={cell}>{v.buyerName}</td>
                  <td style={cell}>{formatMoney(v.amount, v.currency, lang)}</td>
                  <td style={cell}>{tv(`state.${rep.states[v.id]}`)}</td>
                  <td style={cell}>{v.status === 'cancelled' ? '' : formatMoney(Math.max(0, rep.balances[v.id] ?? 0), v.currency, lang)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <p style={muted} data-testid="vr-sold-empty">{t('none')}</p>}
      {soldRows.length > 50 && <p style={muted}>{t('more', { count: soldRows.length - 50 })}</p>}

      <h3 style={{ margin: 0, fontSize: 15 }}>{t('usedTitle')}</h3>
      {usedRows.length ? (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ borderCollapse: 'collapse', width: '100%' }}>
            <thead><tr>{['date', 'booking', 'customer', 'number', 'amount'].map((h) => <th key={h} style={{ ...cell, borderTop: 'none', color: 'rgb(var(--muted))', fontWeight: 500 }}>{t(`col.${h}`)}</th>)}</tr></thead>
            <tbody>
              {usedRows.slice(0, 50).map((u) => (
                <tr key={u.id} data-testid="vr-used-row" data-number={u.voucherNumber}>
                  <td style={cell}>{u.date.slice(0, 10)}</td>
                  <td style={cell}>{u.bookingNumber}</td>
                  <td style={cell}>{u.customer}</td>
                  <td style={cell}>{u.voucherNumber}</td>
                  <td style={cell}>{formatMoney(u.amount, u.currency, lang)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <p style={muted} data-testid="vr-used-empty">{t('none')}</p>}
      {usedRows.length > 50 && <p style={muted}>{t('more', { count: usedRows.length - 50 })}</p>}
    </section>
  )
}
