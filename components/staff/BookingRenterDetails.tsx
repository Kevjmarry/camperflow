'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { staffBookings } from '@/lib/supabase/staffBookings'
import { useCompanyAddon } from '@/components/staff/useCompanyAddon'
import { DRIVER_DETAILS_SAVED_EVENT } from '@/components/staff/DriverEligibilityPanel'
import { LICENCE_CATEGORIES, requiredLicence, type RequiredLicence } from '@/lib/booking/driverEligibility'
import { FREE_DRIVERS, MAX_DRIVERS, driverCap, isExtraDriverExtra, unpaidExtraDrivers } from '@/lib/booking/drivers'
import { hint } from '@/lib/ui/hint'

// Digital contracts, Phase 2 PR A (migration 106): renter and driver details on the booking.
// The guest may have filled them in online (check-in link); staff complete them, compare them
// with the ID and driving licence and mark them verified (after that the guest can't change them).
// Everything runs under the staff member's own session (RLS: own company only).
// Driver eligibility (113): drivers also have a date of birth and licence date; they are saved in
// place by position so a manager's override stays while the details are unchanged.

type Renter = Record<string, string>
// 195: licence categories, shown (and saved) only when the van needs more than B; null = not given.
type Driver = { full_name: string; licence_number: string; date_of_birth: string; licence_issued_on: string; licence_categories?: string[] | null }

const FIELDS = ['full_name', 'date_of_birth', 'id_document_number', 'company_name', 'company_ico', 'company_dic',
  'company_ic_dph', 'represented_by', 'street', 'postal_code', 'city', 'country', 'phone', 'email'] as const
const INDIVIDUAL_ONLY = new Set(['full_name', 'date_of_birth', 'id_document_number'])
const COMPANY_ONLY = new Set(['company_name', 'company_ico', 'company_dic', 'company_ic_dph', 'represented_by'])

const muted: React.CSSProperties = { color: 'rgb(var(--muted))', fontSize: 13 }
const grid: React.CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(200px, 100%), 1fr))', gap: 'var(--space-3)' }
const lbl: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }

export default function BookingRenterDetails({ bookingId, companyId, guestLocale, preload }: {
  bookingId: string; companyId: string; guestLocale: string
  /** Speed (Kevin 2026-12-25): from the booking page: the van (null = no van) and, for the first load,
   *  the booking_renters row (null = none; undefined = read it here). Without it the card reads them. */
  preload?: { vehicle: { max_weight_kg: number | null; seats: number | null } | null; renter?: Record<string, unknown> | null }
}) {
  const t = useTranslations('bookingRenter')
  const th = useTranslations('hints')
  const tf = useTranslations('guestCheckin.fields')
  const tw = useTranslations('guestCheckin.whatsapp')
  const supabase = useMemo(() => createClient(), [])
  const enabled = useCompanyAddon('digital_contracts')

  const [renter, setRenter] = useState<Renter>({ renter_type: 'individual' })
  const [drivers, setDrivers] = useState<Driver[]>([])
  const [meta, setMeta] = useState<{ submitted_at: string | null; verified_at: string | null; exists: boolean }>({ submitted_at: null, verified_at: null, exists: false })
  const [loaded, setLoaded] = useState(false)
  // 153: the guest's online check-in answer to "This number is on WhatsApp" (null = not answered).
  const [onWhatsApp, setOnWhatsApp] = useState<boolean | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  // Nothing filled in yet: show a short summary with "Fill in" instead of a dozen empty fields.
  const [opened, setOpened] = useState(false)
  const [needLicence, setNeedLicence] = useState<RequiredLicence>('B')
  // Migration 200: up to 5 drivers (fewer if the van has fewer seats); paid extra drivers, when
  // the company has an "additional driver" extra (null = it has none, no warning).
  const [cap, setCap] = useState(MAX_DRIVERS)
  const [paidExtraDrivers, setPaidExtraDrivers] = useState<number | null>(null)

  // The page's renter row is used once (the first load); after a save the card reads it again.
  const preloadRenterUsed = useRef(false)
  const load = useCallback(async () => {
    const renterFromPage = !preloadRenterUsed.current && preload?.renter !== undefined
    preloadRenterUsed.current = true
    const [r, d, b, cat, lines] = await Promise.all([
      renterFromPage
        ? Promise.resolve({ data: preload!.renter ?? null })
        : supabase.from('booking_renters').select('*').eq('booking_id', bookingId).eq('company_id', companyId).maybeSingle(),
      supabase.from('booking_drivers').select('position, full_name, licence_number, date_of_birth, licence_issued_on, licence_categories').eq('booking_id', bookingId).eq('company_id', companyId).order('position'),
      preload
        ? Promise.resolve({ data: null })
        : staffBookings(supabase).select('vehicle_id').eq('id', bookingId).eq('company_id', companyId).maybeSingle(),
      supabase.from('extras').select('id, name, name_i18n').eq('company_id', companyId),
      supabase.from('booking_extras').select('catalog_extra_id, quantity').eq('booking_id', bookingId).eq('company_id', companyId).eq('kind', 'extra'),
    ])
    const driverExtras = new Set(((cat.data ?? []) as { id: string; name: string | null; name_i18n: Record<string, string> | null }[])
      .filter((x) => isExtraDriverExtra(x.name_i18n, x.name)).map((x) => x.id))
    setPaidExtraDrivers(driverExtras.size
      ? ((lines.data ?? []) as { catalog_extra_id: string | null; quantity: number | null }[])
        .filter((l) => l.catalog_extra_id && driverExtras.has(l.catalog_extra_id)).reduce((a, l) => a + Number(l.quantity ?? 0), 0)
      : null)
    const vehicleId = ((b.data as { vehicle_id?: string | null } | null)?.vehicle_id as string | null) ?? null
    const v = preload
      ? preload.vehicle
      : vehicleId
        ? (await supabase.from('vehicles').select('max_weight_kg, seats').eq('id', vehicleId).eq('company_id', companyId).maybeSingle()).data
        : null
    setNeedLicence(requiredLicence((v?.max_weight_kg as number | null) ?? null))
    setCap(driverCap((v?.seats as number | null) ?? null))
    const row = (r.data ?? null) as Record<string, unknown> | null
    const next: Renter = { renter_type: (row?.renter_type as string) || 'individual' }
    for (const f of FIELDS) next[f] = row?.[f] == null ? '' : String(row[f])
    setRenter(next)
    setDrivers(((d.data ?? []) as { full_name: string; licence_number: string | null; date_of_birth: string | null; licence_issued_on: string | null; licence_categories: string[] | null }[])
      .map((x) => ({ full_name: x.full_name, licence_number: x.licence_number ?? '', date_of_birth: x.date_of_birth ?? '', licence_issued_on: x.licence_issued_on ?? '', licence_categories: x.licence_categories ?? null })))
    setOnWhatsApp(typeof row?.phone_on_whatsapp === 'boolean' ? row.phone_on_whatsapp : null)
    setMeta({ submitted_at: (row?.submitted_at as string) ?? null, verified_at: (row?.verified_at as string) ?? null, exists: !!row })
    setLoaded(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- preload: the page's data from the first render
  }, [supabase, bookingId, companyId])

  useEffect(() => {
    if (enabled) Promise.resolve().then(load)
  }, [enabled, load])

  if (!enabled) return null

  const isCompany = renter.renter_type === 'company'
  const verified = !!meta.verified_at
  const fmt = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })

  async function save(markVerified: boolean) {
    setBusy(true)
    setMsg(null)
    try {
      const row: Record<string, unknown> = { booking_id: bookingId, company_id: companyId, renter_type: renter.renter_type, updated_at: new Date().toISOString() }
      for (const f of FIELDS) row[f] = renter[f]?.trim() || null
      if (markVerified) {
        const { data: { user } } = await supabase.auth.getUser()
        const { data: me } = await supabase.from('staff_profiles').select('profile_id').eq('auth_user_id', user?.id ?? '').eq('company_id', companyId).maybeSingle()
        row.verified_at = new Date().toISOString()
        row.verified_by = me?.profile_id ?? null
      }
      const up = await supabase.from('booking_renters').upsert(row, { onConflict: 'booking_id' })
      if (up.error) throw up.error
      const list = drivers.filter((d) => d.full_name.trim())
      if (list.length) {
        const ins = await supabase.from('booking_drivers').upsert(list.map((d, i) => ({
          booking_id: bookingId, company_id: companyId, position: i + 1, full_name: d.full_name.trim(), licence_number: d.licence_number.trim() || null,
          date_of_birth: d.date_of_birth || null, licence_issued_on: d.licence_issued_on || null, updated_at: new Date().toISOString(),
          ...(needLicence !== 'B' ? { licence_categories: d.licence_categories ?? null } : {}),
        })), { onConflict: 'booking_id,position' })
        if (ins.error) throw ins.error
      }
      const del = await supabase.from('booking_drivers').delete().eq('booking_id', bookingId).eq('company_id', companyId).gt('position', list.length)
      if (del.error) throw del.error
      window.dispatchEvent(new Event(DRIVER_DETAILS_SAVED_EVENT))
      setMsg({ ok: true, text: markVerified ? t('verifiedMsg') : t('savedMsg') })
      await load()
    } catch {
      setMsg({ ok: false, text: t('errors.save') })
    } finally {
      setBusy(false)
    }
  }

  async function sendLink() {
    setBusy(true)
    setMsg(null)
    try {
      const res = await fetch(`/api/staff/bookings/${bookingId}/checkin-link`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ locale: guestLocale }),
      })
      const body = (await res.json().catch(() => ({}))) as { error?: string }
      setMsg(res.ok ? { ok: true, text: t('linkSent') } : { ok: false, text: body.error === 'no_email' ? t('errors.noEmail') : t('errors.send') })
    } catch {
      setMsg({ ok: false, text: t('errors.send') })
    } finally {
      setBusy(false)
    }
  }

  const status = verified ? t('statusVerified', { at: fmt(meta.verified_at!) })
    : meta.submitted_at ? t('statusSubmitted', { at: fmt(meta.submitted_at) })
    : t('statusEmpty')

  return (
    <div className="surface" data-testid="renter-details" data-loaded={loaded ? 'true' : 'false'}
      style={{ padding: 'var(--space-5)', display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--space-3)', flexWrap: 'wrap', alignItems: 'baseline' }}>
        <h3 style={{ fontSize: 14, fontWeight: 600, color: 'rgb(var(--muted))', margin: 0, textTransform: 'uppercase', letterSpacing: '0.05em' }}>{t('title')}</h3>
        <span data-testid="renter-status" data-status={verified ? 'verified' : meta.submitted_at ? 'submitted' : 'empty'} style={muted}>{status}</span>
      </div>
      <p data-testid="renter-helper" style={{ ...muted, margin: 0 }}>{t('helper')}</p>

      {loaded && !opened && !meta.exists && !meta.submitted_at && (
        <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
          <button type="button" className="btn btn-secondary" data-testid="renter-open" {...hint(th('renterFillIn'))} onClick={() => setOpened(true)}>{t('fillIn')}</button>
          <button type="button" className="btn btn-secondary" data-testid="renter-send-link" {...hint(th('renterSendLink'))} disabled={busy} onClick={sendLink}>{t('sendLink')}</button>
        </div>
      )}
      {loaded && !opened && !meta.exists && !meta.submitted_at && msg && (
        <p role="status" data-testid="renter-msg" style={{ margin: 0, fontSize: 14, color: msg.ok ? 'rgb(var(--success))' : 'rgb(var(--danger))' }}>{msg.text}</p>
      )}

      {loaded && (opened || meta.exists || !!meta.submitted_at) && (<>
        <div style={{ display: 'flex', gap: 'var(--space-4)', flexWrap: 'wrap' }}>
          {(['individual', 'company'] as const).map((type) => (
            <label key={type} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 14 }}>
              <input type="radio" name={`renter-type-${bookingId}`} checked={renter.renter_type === type} disabled={busy}
                data-testid={`renter-type-${type}`} onChange={() => setRenter((r) => ({ ...r, renter_type: type }))} />
              {t(`types.${type}`)}
            </label>
          ))}
        </div>
        <div style={grid}>
          {FIELDS.filter((f) => (isCompany ? !INDIVIDUAL_ONLY.has(f) : !COMPANY_ONLY.has(f))).map((f) => (
            <label key={f} style={lbl}>
              {tf(f)}
              <input className="input" data-testid={`renter-${f}`} type={f === 'date_of_birth' ? 'date' : f === 'email' ? 'email' : 'text'}
                value={renter[f] ?? ''} disabled={busy} onChange={(e) => setRenter((r) => ({ ...r, [f]: e.target.value }))} />
            </label>
          ))}
        </div>
        {onWhatsApp !== null && (
          <span data-testid="renter-whatsapp" data-value={onWhatsApp ? 'yes' : 'no'} style={{ fontSize: 14 }}>
            {tw('question')} <strong>{tw(onWhatsApp ? 'yes' : 'no')}</strong>
          </span>
        )}

        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
          <strong style={{ fontSize: 14 }}>{t('drivers')}</strong>
          {drivers.map((d, i) => (
            <div key={i} style={grid}>
              <label style={lbl}>{tf('driver_name', { n: i + 1 })}
                <input className="input" data-testid={`renter-driver-${i + 1}-name`} value={d.full_name} disabled={busy}
                  onChange={(e) => setDrivers((ds) => ds.map((x, j) => (j === i ? { ...x, full_name: e.target.value } : x)))} />
              </label>
              <label style={lbl}>{tf('licence_number')}
                <input className="input" data-testid={`renter-driver-${i + 1}-licence`} value={d.licence_number} disabled={busy}
                  onChange={(e) => setDrivers((ds) => ds.map((x, j) => (j === i ? { ...x, licence_number: e.target.value } : x)))} />
              </label>
              <label style={lbl}>{tf('driver_date_of_birth')}
                <input className="input" type="date" data-testid={`renter-driver-${i + 1}-dob`} value={d.date_of_birth} disabled={busy}
                  onChange={(e) => setDrivers((ds) => ds.map((x, j) => (j === i ? { ...x, date_of_birth: e.target.value } : x)))} />
              </label>
              <label style={lbl}>{tf('licence_issued_on')}
                <input className="input" type="date" data-testid={`renter-driver-${i + 1}-licence-date`} value={d.licence_issued_on} disabled={busy}
                  onChange={(e) => setDrivers((ds) => ds.map((x, j) => (j === i ? { ...x, licence_issued_on: e.target.value } : x)))} />
              </label>
              {needLicence !== 'B' && (
                <div data-testid={`renter-driver-${i + 1}-categories`} style={{ gridColumn: '1 / -1', display: 'flex', gap: 'var(--space-3)', flexWrap: 'wrap', alignItems: 'center', fontSize: 13 }}>
                  <span>{t('licenceCategories', { need: needLicence })}</span>
                  {LICENCE_CATEGORIES.map((cat) => (
                    <label key={cat} style={{ display: 'flex', alignItems: 'center', gap: 4, minHeight: 32 }}>
                      <input type="checkbox" data-testid={`renter-driver-${i + 1}-cat-${cat}`} disabled={busy}
                        checked={(d.licence_categories ?? []).includes(cat)}
                        onChange={() => setDrivers((ds) => ds.map((x, j) => {
                          if (j !== i) return x
                          const cur = new Set(x.licence_categories ?? [])
                          if (cur.has(cat)) cur.delete(cat); else cur.add(cat)
                          return { ...x, licence_categories: LICENCE_CATEGORIES.filter((c) => cur.has(c)) }
                        }))} />
                      {cat}
                    </label>
                  ))}
                </div>
              )}
            </div>
          ))}
          {drivers.length < cap && (
            <div><button type="button" className="btn btn-secondary" data-testid="renter-add-driver" disabled={busy}
              onClick={() => setDrivers((ds) => [...ds, { full_name: '', licence_number: '', date_of_birth: '', licence_issued_on: '' }])}>{t('addDriver')}</button></div>
          )}
          {(() => {
            const named = drivers.filter((x) => x.full_name.trim()).length
            const unpaid = paidExtraDrivers == null ? 0 : unpaidExtraDrivers(named, paidExtraDrivers)
            return unpaid > 0 ? (
              <p role="status" data-testid="renter-extra-drivers-unpaid" data-unpaid={unpaid} style={{ margin: 0, fontSize: 13, color: 'rgb(var(--warning))' }}>
                {t('extraDriversUnpaid', { drivers: named, free: FREE_DRIVERS, paid: paidExtraDrivers ?? 0, unpaid })}
              </p>
            ) : null
          })()}
        </div>

        <p style={{ ...muted, margin: 0 }}>{t('verifyHelp')}</p>
        <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
          <button type="button" className="btn btn-secondary" data-testid="renter-save" disabled={busy} onClick={() => save(false)}>{t('save')}</button>
          <button type="button" className="btn btn-primary" data-testid="renter-verify" {...hint(th('renterVerify'))} disabled={busy} onClick={() => save(true)}>
            {verified ? t('verifyAgain') : t('verify')}
          </button>
          {!verified && (
            <button type="button" className="btn btn-secondary" data-testid="renter-send-link" {...hint(th('renterSendLink'))} disabled={busy} onClick={sendLink}>{t('sendLink')}</button>
          )}
        </div>
        {msg && <p role="status" data-testid="renter-msg" style={{ margin: 0, fontSize: 14, color: msg.ok ? 'rgb(var(--success))' : 'rgb(var(--danger))' }}>{msg.text}</p>}
      </>)}
    </div>
  )
}
