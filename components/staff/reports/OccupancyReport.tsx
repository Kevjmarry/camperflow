'use client'

import { useEffect, useMemo, useState } from 'react'
import { appNow } from '@/lib/time/appNow'
import { useLocale, useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { EARNING_STATUSES } from '@/lib/finance/bookingTotal'
import { buildOccupancy, type OccBooking, type OccVehicle } from '@/lib/finance/occupancy'

// Occupancy on Reports (managers and admins): how many nights each van was rented in a period,
// the fleet total, and month by month. Confirmed, on-rent and completed bookings count.
// Company-scoped reads under RLS; no DB change.

const box: React.CSSProperties = { padding: 'var(--space-4)', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }
const muted: React.CSSProperties = { fontSize: 13, color: 'rgb(var(--muted))', margin: 0 }
const tile: React.CSSProperties = { border: '1px solid rgb(var(--border))', borderRadius: 'var(--radius)', padding: 'var(--space-3)', display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }
const cell: React.CSSProperties = { padding: '6px 8px', borderTop: '1px solid rgb(var(--border))', textAlign: 'left', whiteSpace: 'nowrap', fontSize: 13 }
const num: React.CSSProperties = { ...cell, textAlign: 'right' }

const validTz = (tz: unknown) => {
  const z = typeof tz === 'string' && tz ? tz : 'UTC'
  try { new Intl.DateTimeFormat('en', { timeZone: z }); return z } catch { return 'UTC' }
}
const shift = (d: string, days: number) => new Date(Date.parse(d + 'T00:00:00Z') + days * 86_400_000).toISOString().slice(0, 10)
const isDay = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d)

function Bar({ value }: { value: number }) {
  return (
    <span aria-hidden style={{ display: 'inline-block', width: 80, height: 6, borderRadius: 3, background: 'rgb(var(--border))', verticalAlign: 'middle', marginRight: 6 }}>
      <span style={{ display: 'block', width: `${Math.min(100, value)}%`, height: '100%', borderRadius: 3, background: 'rgb(var(--accent))' }} />
    </span>
  )
}

export default function OccupancyReport({ today: companyToday }: { today?: string } = {}) {
  const t = useTranslations('occupancyReport')
  const lang = useLocale()
  const supabase = useMemo(() => createClient(), [])
  const [companyId, setCompanyId] = useState<string | null>(null)
  const [timeZone, setTimeZone] = useState('UTC')
  const startDay = companyToday ?? appNow().toISOString().slice(0, 10)
  const [today, setToday] = useState(startDay)
  const [from, setFrom] = useState(`${startDay.slice(0, 4)}-01-01`)
  const [to, setTo] = useState(`${startDay.slice(0, 4)}-12-31`)
  const [vehicles, setVehicles] = useState<OccVehicle[]>([])
  const [bookings, setBookings] = useState<OccBooking[]>([])
  const [loaded, setLoaded] = useState(false)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let alive = true
    void (async () => {
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) return
      const { data: profile } = await supabase.from('staff_profiles').select('company_id, role, can_manage').eq('auth_user_id', user.id).maybeSingle()
      if (!alive || !profile?.company_id || (profile.role !== 'admin' && !profile.can_manage)) return
      const company = profile.company_id as string
      const { data: s } = await supabase.from('company_settings').select('company_timezone').eq('id', company).maybeSingle()
      if (!alive) return
      const tz = validTz(s?.company_timezone)
      const localToday = companyToday ?? appNow().toLocaleDateString('en-CA', { timeZone: tz })
      setTimeZone(tz)
      setToday(localToday)
      setFrom(`${localToday.slice(0, 4)}-01-01`)
      setTo(`${localToday.slice(0, 4)}-12-31`)
      setCompanyId(company)
    })()
    return () => { alive = false }
  }, [supabase, companyToday])

  const valid = isDay(from) && isDay(to) && from <= to && Date.parse(to) - Date.parse(from) <= 3 * 366 * 86_400_000

  useEffect(() => {
    if (!companyId || !valid) return
    let alive = true
    void (async () => {
      const day = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone })
      const [{ data: vs, error: e1 }, { data: bs, error: e2 }] = await Promise.all([
        supabase.from('vehicles').select('id, name, retired_at').eq('company_id', companyId).order('name'),
        supabase.from('bookings').select('vehicle_id, pickup_at, return_at')
          .eq('company_id', companyId).in('status', EARNING_STATUSES as unknown as string[])
          .lt('pickup_at', shift(to, 2)).gt('return_at', shift(from, -1)).limit(10000),
      ])
      if (!alive) return
      if (e1 || e2) { setFailed(true); setLoaded(true); return }
      setFailed(false)
      setVehicles((vs ?? []).map((v) => ({ id: String(v.id), name: String(v.name ?? ''), retiredAt: (v.retired_at as string | null) ?? null })))
      setBookings((bs ?? []).filter((b) => b.pickup_at && b.return_at).map((b) => ({
        vehicleId: (b.vehicle_id as string | null) ?? null, pickupDay: day(String(b.pickup_at)), returnDay: day(String(b.return_at)),
      })))
      setLoaded(true)
    })()
    return () => { alive = false }
  }, [supabase, companyId, from, to, valid, timeZone])

  const rep = useMemo(() => buildOccupancy(vehicles, bookings, valid ? from : today, valid ? to : today), [vehicles, bookings, from, to, valid, today])

  if (!companyId) return null

  const monthName = (m: string) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1, 1)).toLocaleDateString(lang, { month: 'short', year: 'numeric', timeZone: 'UTC' })
  const p = (n: number) => `${n.toLocaleString(lang, { maximumFractionDigits: 1 })} %`
  const top = rep.vans.find((v) => v.nights > 0)

  return (
    <section className="surface" data-testid="occupancy-report" data-loaded={loaded ? 'true' : 'false'} style={{ ...box, marginTop: 'var(--space-5)' }}>
      <h2 style={{ margin: 0, fontSize: 17 }}>{t('title')}</h2>
      <p style={muted}>{t('intro')}</p>

      <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
          {t('from')}
          <input className="input" type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} data-testid="occ-from" data-date-range="occupancy" />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
          {t('to')}
          <input className="input" type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} data-testid="occ-to" data-date-range="occupancy" />
        </label>
      </div>

      {!valid && <p role="alert" style={{ ...muted, color: 'rgb(var(--danger))' }} data-testid="occ-invalid">{t('invalid')}</p>}
      {failed && <p role="alert" style={{ ...muted, color: 'rgb(var(--danger))' }}>{t('failed')}</p>}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 'var(--space-2)' }}>
        <div style={tile} data-testid="occ-total" data-pct={rep.pct} data-nights={rep.nights} data-available={rep.available}>
          <span style={muted}>{t('tiles.occupancy')}</span>
          <strong style={{ fontSize: 18 }}>{p(rep.pct)}</strong>
          <span style={muted}>{t('nightsOf', { nights: rep.nights, available: rep.available })}</span>
        </div>
        <div style={tile} data-testid="occ-bookings" data-count={rep.bookings}>
          <span style={muted}>{t('tiles.bookings')}</span>
          <strong style={{ fontSize: 18 }}>{rep.bookings}</strong>
        </div>
        <div style={tile} data-testid="occ-top" data-van={top?.id ?? ''}>
          <span style={muted}>{t('tiles.top')}</span>
          <strong style={{ fontSize: 18, overflowWrap: 'anywhere' }}>{top ? top.name : '—'}</strong>
          {top && <span style={muted}>{p(top.pct)}</span>}
        </div>
      </div>

      {rep.vans.length === 0 ? (
        <p style={muted} data-testid="occ-empty">{t('empty')}</p>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ borderCollapse: 'collapse', width: '100%' }} data-testid="occ-vans">
            <thead>
              <tr>
                <th style={cell}>{t('cols.van')}</th>
                <th style={num}>{t('cols.occupancy')}</th>
                <th style={num}>{t('cols.nights')}</th>
                <th style={num}>{t('cols.bookings')}</th>
                <th style={num}>{t('cols.avg')}</th>
              </tr>
            </thead>
            <tbody>
              {rep.vans.map((v) => (
                <tr key={v.id} data-testid="occ-van-row" data-van={v.id} data-pct={v.pct} data-nights={v.nights} data-available={v.available}>
                  <td style={cell}>{v.name}</td>
                  <td style={num}><Bar value={v.pct} />{p(v.pct)}</td>
                  <td style={num}>{v.nights} / {v.available}</td>
                  <td style={num}>{v.bookings}</td>
                  <td style={num}>{v.avgNights ? v.avgNights.toLocaleString(lang) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {rep.months.length > 1 && rep.vans.length > 0 && (
        <details data-testid="occ-months-box">
          <summary style={{ cursor: 'pointer', fontSize: 14 }}>{t('byMonth')}</summary>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ borderCollapse: 'collapse', width: '100%', marginTop: 'var(--space-2)' }} data-testid="occ-months">
              <tbody>
                {rep.months.map((m) => (
                  <tr key={m.month} data-testid="occ-month-row" data-month={m.month} data-pct={m.pct}>
                    <td style={cell}>{monthName(m.month)}</td>
                    <td style={num}><Bar value={m.pct} />{p(m.pct)}</td>
                    <td style={num}>{m.nights} / {m.available}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </section>
  )
}
