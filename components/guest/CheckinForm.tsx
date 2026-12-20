'use client'

import { useMemo, useState, type FormEvent } from 'react'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { runGuestAction } from '@/lib/offline/guestOutbox'
import type { CheckinData, CheckinDriver, CheckinRenter } from '@/lib/guest/checkin'
import { LICENCE_CATEGORIES, checkDriver, pickupDate, type DriverRules } from '@/lib/booking/driverEligibility'
import { MAX_DRIVERS } from '@/lib/booking/drivers'

// Online check-in (migration 106). Saves through guest_save_checkin(code, token, …), which checks
// the booking's secret token and refuses changes once staff have verified the details.
// Driver eligibility (113): each driver's date of birth and licence date; a driver who doesn't meet
// the company's limits gets a warning (the form can still be sent; staff decide at handover).
// Licence categories (195): asked only when the van needs more than B (from its weight).

const label: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 4, fontSize: 14, fontWeight: 500 }
const grid: React.CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 'var(--space-4)' }
const card: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 'var(--space-4)', padding: 'var(--space-5)', border: '1px solid rgb(var(--border-light))', borderRadius: 'var(--radius)' }

type Renter = Required<{ [K in keyof Omit<CheckinRenter, 'phone_on_whatsapp'>]: string }>

const RENTER_FIELDS: (keyof Renter)[] = [
  'renter_type', 'full_name', 'street', 'postal_code', 'city', 'country', 'date_of_birth', 'id_document_number',
  'phone', 'email', 'company_name', 'company_ico', 'company_dic', 'company_ic_dph', 'represented_by',
]

function toForm(r: CheckinRenter): Renter {
  const out = {} as Renter
  for (const k of RENTER_FIELDS) out[k] = String((r as unknown as Record<string, unknown>)[k] ?? '')
  if (out.renter_type !== 'company') out.renter_type = 'individual'
  return out
}

export default function CheckinForm({ code, token, initial }: { code: string; token: string; initial: CheckinData }) {
  const t = useTranslations('guestCheckin')
  const tOff = useTranslations('guestOffline')
  const [queued, setQueued] = useState(false)
  const supabase = useMemo(() => createClient(), [])
  const [renter, setRenter] = useState<Renter>(() => toForm(initial.renter))
  // 153: is the phone number on WhatsApp? null = not answered (staff then see both message buttons).
  const [onWhatsApp, setOnWhatsApp] = useState<boolean | null>(initial.renter.phone_on_whatsapp ?? null)
  const [drivers, setDrivers] = useState<CheckinDriver[]>(() =>
    initial.drivers.length ? initial.drivers.map((d) => ({
      full_name: d.full_name, licence_number: d.licence_number ?? '',
      date_of_birth: d.date_of_birth ?? '', licence_issued_on: d.licence_issued_on ?? '',
      licence_categories: d.licence_categories ?? null,
    }))
      : [{
        full_name: initial.renter.renter_type === 'company' ? '' : initial.renter.full_name ?? '', licence_number: '',
        date_of_birth: initial.renter.renter_type === 'company' ? '' : initial.renter.date_of_birth ?? '', licence_issued_on: '',
      }])
  const needLicence = initial.required_licence === 'C1' || initial.required_licence === 'C' ? initial.required_licence : null
  const rules: DriverRules = { ...(initial.driver_rules ?? { min_age: null, max_age: null, min_licence_years: null }), licence: needLicence ?? 'B' }
  const onDate = pickupDate(initial.pickup_at, initial.timezone)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(!!initial.submitted_at)
  const locked = initial.locked
  const isCompany = renter.renter_type === 'company'

  const set = (k: keyof Renter) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    setRenter((r) => ({ ...r, [k]: e.target.value }))
    setSaved(false)
  }
  const setDriver = (i: number, k: 'full_name' | 'licence_number' | 'date_of_birth' | 'licence_issued_on', v: string) => {
    setDrivers((ds) => ds.map((d, j) => (j === i ? { ...d, [k]: v } : d)))
    setSaved(false)
  }

  const toggleCategory = (i: number, cat: string) => {
    setDrivers((ds) => ds.map((d, j) => {
      if (j !== i) return d
      const cur = new Set(d.licence_categories ?? [])
      if (cur.has(cat)) cur.delete(cat); else cur.add(cat)
      return { ...d, licence_categories: LICENCE_CATEGORIES.filter((c) => cur.has(c)) }
    }))
    setSaved(false)
  }

  const field = (k: keyof Renter, opts: { type?: string; required?: boolean; autoComplete?: string } = {}) => (
    <label style={label}>
      <span>{t(`fields.${k}`)}{opts.required && <span style={{ color: 'rgb(var(--danger))' }}> *</span>}</span>
      <input className="input" data-testid={`checkin-${k}`} type={opts.type ?? 'text'} value={renter[k]} onChange={set(k)}
        disabled={locked || busy} autoComplete={opts.autoComplete} />
    </label>
  )

  async function save(e: FormEvent) {
    e.preventDefault()
    setError('')
    const need: (keyof Renter)[] = isCompany
      ? ['company_name', 'company_ico', 'represented_by', 'street', 'postal_code', 'city', 'country', 'phone', 'email']
      : ['full_name', 'date_of_birth', 'id_document_number', 'street', 'postal_code', 'city', 'country', 'phone', 'email']
    if (need.some((k) => !renter[k].trim()) || drivers.some((d) => !d.full_name.trim() || !(d.licence_number ?? '').trim() || !d.date_of_birth || !d.licence_issued_on
      || (needLicence && !(d.licence_categories ?? []).length))) {
      setError(t('errors.required'))
      return
    }
    setBusy(true)
    try {
      const payload: Record<string, string | boolean | null> = {}
      for (const k of RENTER_FIELDS) payload[k] = renter[k].trim() || null
      payload.phone_on_whatsapp = onWhatsApp
      // No signal: kept on the phone and sent automatically later (lib/offline/guestOutbox).
      const sent = await runGuestAction(supabase, { kind: 'checkin', code, token, files: [], args: {
        renter: payload,
        drivers: drivers.map((d) => ({
          full_name: d.full_name.trim(), licence_number: (d.licence_number ?? '').trim() || null,
          date_of_birth: d.date_of_birth || null, licence_issued_on: d.licence_issued_on || null,
          // 195: sent only when asked; otherwise the saved categories stay as they are.
          ...(needLicence ? { licence_categories: d.licence_categories ?? [] } : {}),
        })),
      } })
      if (sent.ok && sent.queued) { setQueued(true); return }
      const res = sent.ok ? { ok: true as const } : { ok: false as const, error: sent.error, field: sent.field }
      if (!res.ok) {
        setError(res.error === 'locked' ? t('errors.locked')
          : res.field === 'date_of_birth' ? t('errors.dateOfBirth')
          : res.field === 'email' ? t('errors.email')
          : res.field === 'driver_dates' ? t('errors.driverDates')
          : t('errors.generic'))
        return
      }
      setSaved(true)
    } catch {
      setError(t('errors.generic'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={save} data-testid="checkin-form" data-locked={locked ? 'true' : 'false'} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
      {locked && <p role="status" data-testid="checkin-locked" style={{ margin: 0 }}>{t('locked')}</p>}

      <section style={card}>
        <h2 style={{ margin: 0, fontSize: 18 }}>{t('renterTitle')}</h2>
        <div style={{ display: 'flex', gap: 'var(--space-5)', flexWrap: 'wrap' }}>
          {(['individual', 'company'] as const).map((type) => (
            <label key={type} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <input type="radio" name="renter_type" value={type} data-testid={`checkin-type-${type}`}
                checked={renter.renter_type === type} disabled={locked || busy}
                onChange={() => { setRenter((r) => ({ ...r, renter_type: type })); setSaved(false) }} />
              {t(`types.${type}`)}
            </label>
          ))}
        </div>
        {isCompany ? (
          <div style={grid}>
            {field('company_name', { required: true, autoComplete: 'organization' })}
            {field('company_ico', { required: true })}
            {field('company_dic')}
            {field('company_ic_dph')}
            {field('represented_by', { required: true })}
          </div>
        ) : (
          <div style={grid}>
            {field('full_name', { required: true, autoComplete: 'name' })}
            {field('date_of_birth', { type: 'date', required: true, autoComplete: 'bday' })}
            {field('id_document_number', { required: true })}
          </div>
        )}
        <div style={grid}>
          {field('street', { required: true, autoComplete: 'street-address' })}
          {field('postal_code', { required: true, autoComplete: 'postal-code' })}
          {field('city', { required: true, autoComplete: 'address-level2' })}
          {field('country', { required: true, autoComplete: 'country-name' })}
          {field('phone', { type: 'tel', required: true, autoComplete: 'tel' })}
          {field('email', { type: 'email', required: true, autoComplete: 'email' })}
        </div>
        <fieldset data-testid="checkin-whatsapp" style={{ border: 0, padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
          <legend style={{ fontSize: 14, fontWeight: 500, padding: 0, marginBottom: 6 }}>{t('whatsapp.question')}</legend>
          <div style={{ display: 'flex', gap: 'var(--space-5)', flexWrap: 'wrap' }}>
            {([true, false] as const).map((v) => (
              <label key={String(v)} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14 }}>
                <input type="radio" name="phone_on_whatsapp" data-testid={`checkin-whatsapp-${v ? 'yes' : 'no'}`}
                  checked={onWhatsApp === v} disabled={locked || busy}
                  onChange={() => { setOnWhatsApp(v); setSaved(false) }} />
                {t(v ? 'whatsapp.yes' : 'whatsapp.no')}
              </label>
            ))}
          </div>
        </fieldset>
      </section>

      <section style={card}>
        <h2 style={{ margin: 0, fontSize: 18 }}>{t('driversTitle')}</h2>
        <p style={{ margin: 0, color: 'rgb(var(--text-secondary))', fontSize: 14 }}>{t('driversHelp')}</p>
        {drivers.map((d, i) => (
          <div key={i} style={grid} data-testid={`checkin-driver-${i + 1}`}>
            <label style={label}>
              <span>{t('fields.driver_name', { n: i + 1 })}<span style={{ color: 'rgb(var(--danger))' }}> *</span></span>
              <input className="input" data-testid={`checkin-driver-${i + 1}-name`} value={d.full_name} disabled={locked || busy}
                onChange={(e) => setDriver(i, 'full_name', e.target.value)} />
            </label>
            <label style={label}>
              <span>{t('fields.licence_number')}<span style={{ color: 'rgb(var(--danger))' }}> *</span></span>
              <input className="input" data-testid={`checkin-driver-${i + 1}-licence`} value={d.licence_number ?? ''} disabled={locked || busy}
                onChange={(e) => setDriver(i, 'licence_number', e.target.value)} />
            </label>
            <label style={label}>
              <span>{t('fields.driver_date_of_birth')}<span style={{ color: 'rgb(var(--danger))' }}> *</span></span>
              <input className="input" type="date" data-testid={`checkin-driver-${i + 1}-dob`} value={d.date_of_birth ?? ''} disabled={locked || busy}
                onChange={(e) => setDriver(i, 'date_of_birth', e.target.value)} />
            </label>
            <label style={label}>
              <span>{t('fields.licence_issued_on')}<span style={{ color: 'rgb(var(--danger))' }}> *</span></span>
              <input className="input" type="date" data-testid={`checkin-driver-${i + 1}-licence-date`} value={d.licence_issued_on ?? ''} disabled={locked || busy}
                onChange={(e) => setDriver(i, 'licence_issued_on', e.target.value)} />
            </label>
            {needLicence && (
              <fieldset data-testid={`checkin-driver-${i + 1}-categories`} style={{ gridColumn: '1 / -1', border: 0, padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
                <legend style={{ fontSize: 14, fontWeight: 500, padding: 0, marginBottom: 6 }}>
                  {t('licenceCategories.question', { need: needLicence })}<span style={{ color: 'rgb(var(--danger))' }}> *</span>
                </legend>
                <div style={{ display: 'flex', gap: 'var(--space-4)', flexWrap: 'wrap' }}>
                  {LICENCE_CATEGORIES.map((cat) => (
                    <label key={cat} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 14, minHeight: 32 }}>
                      <input type="checkbox" data-testid={`checkin-driver-${i + 1}-cat-${cat}`} disabled={locked || busy}
                        checked={(d.licence_categories ?? []).includes(cat)} onChange={() => toggleCategory(i, cat)} />
                      {cat}
                    </label>
                  ))}
                </div>
              </fieldset>
            )}
            {onDate && (() => {
              const c = checkDriver(rules, {
                date_of_birth: d.date_of_birth || null, licence_issued_on: d.licence_issued_on || null,
                // Not ticked yet is not a warning: the form asks for it on send.
                licence_categories: needLicence && (d.licence_categories ?? []).length ? d.licence_categories : null,
              }, onDate)
              if (c.status !== 'fail') return null
              return (
                <p role="alert" data-testid={`checkin-driver-${i + 1}-warning`} style={{ gridColumn: '1 / -1', margin: 0, padding: '8px 12px', borderRadius: 'var(--radius)', background: 'rgb(var(--warning) / 0.12)', color: 'rgb(var(--text))', fontSize: 14 }}>
                  {c.reasons.map((r) => r === 'too_young' ? t('eligibility.tooYoung', { min: rules.min_age ?? 0 })
                    : r === 'too_old' ? t('eligibility.tooOld', { max: rules.max_age ?? 0 })
                    : r === 'licence_category' ? t('eligibility.licenceCategory', { need: needLicence ?? 'B' })
                    : t('eligibility.licenceTooNew', { years: rules.min_licence_years ?? 0 })).join(' ')}{' '}
                  {t('eligibility.contactUs')}
                </p>
              )
            })()}
            {i >= 1 && !locked && (
              <div style={{ alignSelf: 'end' }}>
                <button type="button" className="btn btn-secondary" data-testid={i === 1 ? 'checkin-remove-driver' : `checkin-remove-driver-${i + 1}`}
                  onClick={() => { setDrivers((ds) => ds.filter((_, j) => j !== i)); setSaved(false) }}>{t('removeDriver')}</button>
              </div>
            )}
          </div>
        ))}
        {drivers.length < MAX_DRIVERS && !locked && (
          <div>
            <button type="button" className="btn btn-secondary" data-testid="checkin-add-driver"
              onClick={() => { setDrivers((ds) => [...ds, { full_name: '', licence_number: '', date_of_birth: '', licence_issued_on: '' }]); setSaved(false) }}>{t('addDriver')}</button>
          </div>
        )}
      </section>

      <p style={{ margin: 0, color: 'rgb(var(--text-secondary))', fontSize: 13 }}>{t('privacy')}</p>
      {error && <p role="alert" data-testid="checkin-error" style={{ margin: 0, color: 'rgb(var(--danger))' }}>{error}</p>}
      {!locked && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', flexWrap: 'wrap' }}>
          <button type="submit" className="btn btn-primary" data-testid="checkin-save" disabled={busy}>
            {busy ? t('saving') : t('save')}
          </button>
          {saved && <span role="status" data-testid="checkin-saved" style={{ color: 'rgb(var(--success))' }}>{t('saved')}</span>}
          {queued && !saved && <span role="status" data-testid="checkin-queued" style={{ color: 'rgb(var(--success))' }}>{tOff('queued')}</span>}
        </div>
      )}
    </form>
  )
}
