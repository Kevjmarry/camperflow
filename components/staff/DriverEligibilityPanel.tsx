'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { staffBookings } from '@/lib/supabase/staffBookings'
import { getStaffProfileShared, getUserShared } from '@/lib/supabase/staffMe'
import { hint } from '@/lib/ui/hint'
import {
  DRIVER_RULE_COLUMNS, blocksHandover, checkDriver, effectiveRules, hasRules, pickupDate,
  type DriverCheck, type DriverRuleSettings,
} from '@/lib/booking/driverEligibility'

// Driver eligibility (migration 113) at contract preparation and handover: each driver checked
// against the company's limits on the pickup date. A driver who fails blocks the contract and the
// handover until a manager records an override with a reason (the database checks the role and
// stamps who and when). Missing dates only warn. Hidden when the company has set no limits.
// Runs under the staff member's own session; every query is scoped to their company.

export const DRIVER_DETAILS_SAVED_EVENT = 'camperflow:driver-details-saved'

type DriverRow = {
  id: string; position: number; full_name: string; date_of_birth: string | null; licence_issued_on: string | null
  licence_categories: string[] | null // 195
  override_reason: string | null; override_at: string | null
}

/** Speed (Kevin 2026-12-25): what the booking page already read (company settings row, pickup time,
 *  the van's weight); without it the panel reads them. The drivers are always read here. */
export type DriverPanelPreload = { settings: Record<string, unknown>; pickupAt: string | null; maxWeightKg: number | null }

export default function DriverEligibilityPanel({ bookingId, onBlockedChange, preload }: {
  bookingId: string; onBlockedChange?: (blocked: boolean) => void; preload?: DriverPanelPreload
}) {
  const t = useTranslations('driverEligibility')
  const th = useTranslations('hints')
  const supabase = useMemo(() => createClient(), [])
  const [state, setState] = useState<{
    companyId: string; canManage: boolean; settings: Partial<DriverRuleSettings>; onDate: string | null; drivers: DriverRow[]
    maxWeightKg: number | null // 195: the van's weight says which licence it needs
  } | null>(null)
  const [reasons, setReasons] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  const load = useCallback(async () => {
    // Speed (Kevin 2026-12-25): the signed-in user and profile the staff shell already read.
    const { data: { user } } = await getUserShared()
    if (!user) return
    const { data: me } = await getStaffProfileShared(user.id)
    if (!me?.company_id) return
    const companyId = me.company_id as string
    const [s, b, d] = await Promise.all([
      preload
        ? Promise.resolve({ data: preload.settings })
        : supabase.from('company_settings').select(`company_timezone, ${DRIVER_RULE_COLUMNS.join(', ')}`).eq('id', companyId).maybeSingle(),
      preload
        ? Promise.resolve({ data: { pickup_at: preload.pickupAt, vehicle_id: null } })
        : staffBookings(supabase).select('pickup_at, vehicle_id').eq('id', bookingId).eq('company_id', companyId).maybeSingle(),
      supabase.from('booking_drivers').select('id, position, full_name, date_of_birth, licence_issued_on, licence_categories, override_reason, override_at')
        .eq('booking_id', bookingId).eq('company_id', companyId).order('position'),
    ])
    const settings = (s.data ?? {}) as Partial<DriverRuleSettings> & { company_timezone?: string | null }
    const vehicleId = (b.data?.vehicle_id as string | null) ?? null
    const v = preload
      ? { max_weight_kg: preload.maxWeightKg }
      : vehicleId
        ? (await supabase.from('vehicles').select('max_weight_kg').eq('id', vehicleId).eq('company_id', companyId).maybeSingle()).data
        : null
    setState({
      companyId,
      canManage: me.role === 'admin' || !!me.can_manage,
      settings,
      onDate: pickupDate((b.data?.pickup_at as string | null) ?? null, settings.company_timezone),
      drivers: (d.data ?? []) as DriverRow[],
      maxWeightKg: (v?.max_weight_kg as number | null) ?? null,
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- preload: the page's data from the first render
  }, [supabase, bookingId])

  useEffect(() => {
    Promise.resolve().then(load)
    const onSaved = () => { void load() }
    window.addEventListener(DRIVER_DETAILS_SAVED_EVENT, onSaved)
    return () => window.removeEventListener(DRIVER_DETAILS_SAVED_EVENT, onSaved)
  }, [load])

  const rules = effectiveRules(state?.settings, state?.maxWeightKg)
  const active = !!state && hasRules(rules) && !!state.onDate
  const checks: { row: DriverRow; check: DriverCheck }[] = active
    ? state!.drivers.map((row) => ({ row, check: checkDriver(rules, row, state!.onDate!) }))
    : []
  const blocked = checks.some(({ row, check }) => blocksHandover(check, row.override_reason))

  useEffect(() => { onBlockedChange?.(blocked) }, [blocked, onBlockedChange])

  if (!active || checks.length === 0) return null

  const reasonText = (c: DriverCheck) => c.reasons.map((r) =>
    r === 'too_young' ? t('tooYoung', { age: c.age ?? 0, min: rules.min_age ?? 0 })
      : r === 'too_old' ? t('tooOld', { age: c.age ?? 0, max: rules.max_age ?? 0 })
      : r === 'licence_category' ? t('licenceCategory', { need: rules.licence ?? 'B' })
      : t('licenceTooNew', { years: c.licenceYears ?? 0, min: rules.min_licence_years ?? 0 })).join(' ')
  const missingText = (c: DriverCheck) => c.missing.map((m) => m === 'licence_categories'
    ? t('missingCategories', { need: rules.licence ?? 'B' })
    : t(m === 'date_of_birth' ? 'missingDob' : 'missingLicenceDate')).join(' ')
  const fmt = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })

  async function setOverride(row: DriverRow, reason: string | null) {
    setMsg(null)
    if (reason !== null && reason.trim().length < 5) { setMsg({ ok: false, text: t('reasonTooShort') }); return }
    setBusy(true)
    const { error } = await supabase.from('booking_drivers').update({ override_reason: reason?.trim() ?? null })
      .eq('id', row.id).eq('company_id', state!.companyId)
    setBusy(false)
    if (error) { setMsg({ ok: false, text: error.code === '42501' ? t('managersOnly') : t('saveFailed') }); return }
    setReasons((r) => ({ ...r, [row.id]: '' }))
    setMsg({ ok: true, text: reason ? t('overrideSaved') : t('overrideRemoved') })
    await load()
  }

  const rulesLine = [
    rules.min_age != null ? t('ruleMinAge', { n: rules.min_age }) : null,
    rules.max_age != null ? t('ruleMaxAge', { n: rules.max_age }) : null,
    rules.min_licence_years != null ? t('ruleLicence', { n: rules.min_licence_years }) : null,
    rules.licence && rules.licence !== 'B' ? t('ruleCategory', { need: rules.licence }) : null,
  ].filter(Boolean).join(' · ')

  return (
    <div data-testid="driver-eligibility" data-blocked={blocked ? 'true' : 'false'}
      style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', padding: 'var(--space-3)', borderRadius: 'var(--radius)',
        border: `1px solid rgb(var(${blocked ? '--danger' : '--border'}))` }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--space-2)', flexWrap: 'wrap', alignItems: 'baseline' }}>
        <strong style={{ fontSize: 14 }}>{t('title')}</strong>
        <span style={{ fontSize: 12, color: 'rgb(var(--muted))' }}>{rulesLine}</span>
      </div>
      {checks.map(({ row, check }) => {
        // A fail, or missing licence categories for a heavy van (195), needs a manager's override.
        const needsOverride = check.status === 'fail' || check.missing.includes('licence_categories')
        const overridden = needsOverride && !!row.override_reason
        const color = check.status === 'ok' || overridden ? '--success' : needsOverride ? '--danger' : '--warning'
        return (
          <div key={row.id} data-testid={`driver-check-${row.position}`} data-status={overridden ? 'overridden' : check.status}
            style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 14 }}>
            <div>
              <span style={{ fontWeight: 600 }}>{row.full_name}</span>{' '}
              <span style={{ color: `rgb(var(${color}))` }}>
                {check.status === 'ok' ? t('ok') : overridden ? t('overridden') : check.status === 'fail' ? reasonText(check) : missingText(check)}
              </span>
            </div>
            {overridden && (
              <div style={{ fontSize: 13, color: 'rgb(var(--muted))' }}>
                {t('overrideNote', { reason: row.override_reason ?? '', at: row.override_at ? fmt(row.override_at) : '' })}{' '}
                {state!.canManage && (
                  <button type="button" className="btn btn-secondary" style={{ padding: '2px 8px', fontSize: 12 }} disabled={busy}
                    data-testid={`driver-override-remove-${row.position}`} {...hint(th('bkDriverRemoveApproval'))} onClick={() => setOverride(row, null)}>{t('removeOverride')}</button>
                )}
              </div>
            )}
            {needsOverride && !overridden && (state!.canManage ? (
              <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', alignItems: 'center' }}>
                <input className="input" style={{ flex: '1 1 220px' }} placeholder={t('reasonPlaceholder')} maxLength={500}
                  data-testid={`driver-override-reason-${row.position}`} value={reasons[row.id] ?? ''} disabled={busy}
                  onChange={(e) => setReasons((r) => ({ ...r, [row.id]: e.target.value }))} />
                <button type="button" className="btn btn-secondary" disabled={busy} data-testid={`driver-override-save-${row.position}`} {...hint(th('bkDriverApprove'))}
                  onClick={() => setOverride(row, reasons[row.id] ?? '')}>{t('override')}</button>
              </div>
            ) : (
              <span data-testid={`driver-ask-manager-${row.position}`} style={{ fontSize: 13, color: 'rgb(var(--danger))' }}>{t('askManager')}</span>
            ))}
          </div>
        )
      })}
      {blocked && <p data-testid="driver-eligibility-blocked" style={{ margin: 0, fontSize: 13, color: 'rgb(var(--danger))' }}>{t('blocked')}</p>}
      {msg && <p role="status" data-testid="driver-eligibility-msg" style={{ margin: 0, fontSize: 13, color: msg.ok ? 'rgb(var(--success))' : 'rgb(var(--danger))' }}>{msg.text}</p>}
    </div>
  )
}
