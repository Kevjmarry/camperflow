'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { useSectionSave } from '@/components/staff/company/SaveRegistry'
import { DRIVER_RULE_COLUMNS, effectiveRules, rulesHint, type DriverRuleSettings } from '@/lib/booking/driverEligibility'

// Driver eligibility (migration 113): the company's own driver limits and its insurer's, on the
// Company settings page. Both are optional; the stricter of the two applies. Saved by the page's one
// Save button (only these columns, scoped to the company; RLS lets managers write company_settings).
// `reloadToken` changes when the page imported values from documents: reload, keeping unsaved typing.

type Key = (typeof DRIVER_RULE_COLUMNS)[number]
type Form = Record<Key, string>

const EMPTY: Form = {
  driver_min_age: '', driver_max_age: '', driver_min_licence_years: '',
  insurer_min_age: '', insurer_max_age: '', insurer_min_licence_years: '',
}
const LIMITS: Record<Key, [number, number]> = {
  driver_min_age: [16, 99], driver_max_age: [16, 120], driver_min_licence_years: [0, 80],
  insurer_min_age: [16, 99], insurer_max_age: [16, 120], insurer_min_licence_years: [0, 80],
}

export default function DriverRequirementsSection({ companyId, isAdmin, reloadToken = 0 }: { companyId: string; isAdmin: boolean; reloadToken?: number }) {
  const t = useTranslations('driverRequirements')
  const supabase = useMemo(() => createClient(), [])
  const [form, setForm] = useState<Form>(EMPTY)
  // The limits as last loaded or saved: anything different is an unsaved change.
  const [base, setBase] = useState<Form>(EMPTY)
  const baseRef = useRef<Form>(EMPTY)
  const [busy, setBusy] = useState(false)
  // Fields stay disabled until the saved limits are loaded, so typing is never overwritten by the load.
  const [loaded, setLoaded] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => {
    let cancelled = false
    supabase.from('company_settings').select(DRIVER_RULE_COLUMNS.join(', ')).eq('id', companyId).maybeSingle()
      .then(({ data }) => {
        if (cancelled) return
        if (data) {
          const row = data as unknown as Record<Key, number | null>
          const next = { ...EMPTY }
          for (const k of DRIVER_RULE_COLUMNS) next[k] = row[k] == null ? '' : String(row[k])
          // A reload never throws away what the user is typing: only untouched fields take the new value.
          const oldBase = baseRef.current
          setForm((cur) => {
            const merged = { ...cur }
            for (const k of DRIVER_RULE_COLUMNS) if (cur[k] === oldBase[k]) merged[k] = next[k]
            return merged
          })
          baseRef.current = next
          setBase(next)
        }
        setLoaded(true)
      })
    return () => { cancelled = true }
  }, [supabase, companyId, reloadToken])

  const values = Object.fromEntries(DRIVER_RULE_COLUMNS.map((k) => [k, form[k].trim() === "" ? null : Number(form[k])])) as unknown as DriverRuleSettings
  const hint = rulesHint(values)
  const eff = effectiveRules(values)

  async function save(): Promise<boolean> {
    setMsg(null)
    for (const k of DRIVER_RULE_COLUMNS) {
      const v = values[k]
      if (v != null && !(Number.isInteger(v) && v >= LIMITS[k][0] && v <= LIMITS[k][1])) { setMsg({ ok: false, text: t('errors.range') }); return false }
    }
    if ((values.driver_min_age != null && values.driver_max_age != null && values.driver_min_age > values.driver_max_age)
      || (values.insurer_min_age != null && values.insurer_max_age != null && values.insurer_min_age > values.insurer_max_age)) {
      setMsg({ ok: false, text: t('errors.minMax') }); return false
    }
    setBusy(true)
    const saved = form
    const { data, error } = await supabase.from('company_settings').update(values).eq('id', companyId).select('id')
    setBusy(false)
    if (error || !data?.length) { setMsg({ ok: false, text: t('errors.save') }); return false }
    baseRef.current = saved
    setBase(saved)
    setMsg({ ok: true, text: t('saved') })
    return true
  }
  const dirty = loaded && DRIVER_RULE_COLUMNS.some((k) => form[k] !== base[k])
  useSectionSave('driver-requirements', isAdmin && dirty, save)

  const input = (k: Key) => (
    <div key={k}>
      <label htmlFor={`dr-${k}`} className="label">{t(`fields.${k.replace(/^(driver|insurer)_/, '')}`)}</label>
      <input id={`dr-${k}`} data-testid={`driver-req-${k}`} type="number" inputMode="numeric" className="input" min={LIMITS[k][0]} max={LIMITS[k][1]}
        step={1} value={form[k]} placeholder={t('noLimit')} disabled={!isAdmin || busy || !loaded} style={{ width: '100%' }}
        onChange={(e) => { setForm((f) => ({ ...f, [k]: e.target.value })); setMsg(null) }} />
    </div>
  )
  const grid: React.CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(160px, 100%), 1fr))', gap: 'var(--space-4)' }
  const effParts = [
    eff.min_age != null ? t('effective.minAge', { n: eff.min_age }) : null,
    eff.max_age != null ? t('effective.maxAge', { n: eff.max_age }) : null,
    eff.min_licence_years != null ? t('effective.licence', { n: eff.min_licence_years }) : null,
  ].filter(Boolean)

  return (
    <div id="driver-requirements" data-testid="driver-requirements" data-loaded={loaded ? 'true' : 'false'} data-dirty={dirty ? 'true' : 'false'}>
      <h2 style={{ fontSize: '20px', marginBottom: 'var(--space-2)', color: 'rgb(var(--text))' }}>{t('title')}</h2>
      <p className="helper-text" style={{ marginBottom: 'var(--space-4)' }}>{t('helper')}</p>
      <p className="label" style={{ margin: '0 0 var(--space-2)' }}>{t('company')}</p>
      <div style={grid}>{(['driver_min_age', 'driver_max_age', 'driver_min_licence_years'] as Key[]).map(input)}</div>
      <p className="label" style={{ margin: 'var(--space-4) 0 var(--space-2)' }}>{t('insurer')}</p>
      <div style={grid}>{(['insurer_min_age', 'insurer_max_age', 'insurer_min_licence_years'] as Key[]).map(input)}</div>
      {hint && (
        <p data-testid="driver-req-hint" data-rule-hint={hint} style={{ margin: 'var(--space-3) 0 0', fontSize: 14, color: 'rgb(var(--warning))' }}>
          {t(hint === 'company_only' ? 'hintCompanyOnly' : 'hintInsurerOnly')}
        </p>
      )}
      <p data-testid="driver-req-effective" className="helper-text" style={{ margin: 'var(--space-3) 0 0' }}>
        {effParts.length ? t('effective.label', { rules: effParts.join(' · ') }) : t('effective.none')}
      </p>
      {msg && <p role="status" data-testid="driver-req-msg" style={{ margin: 'var(--space-3) 0 0', fontSize: 14, color: msg.ok ? 'rgb(var(--success))' : 'rgb(var(--danger))' }}>{msg.text}</p>}
    </div>
  )
}
