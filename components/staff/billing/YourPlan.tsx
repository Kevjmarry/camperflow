'use client'

import { useEffect, useMemo, useState } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import {
  ADDON_PRICES, PAID_ADDONS, PLAN_CATALOG, PLAN_KEYS, daysLeft, isPlanKey, monthlyTotal, smallestPlanFor,
  type BillingStatus, type PaidAddon, type PlanKey,
} from '@/lib/billing/catalog'

// "Your plan" (plans & add-ons PR A, migration 160): trial / grace / limited state with days
// left, each paid add-on (on, trial, off) with its price at the chosen plan size, and a plan
// picker with the monthly total. Paying online comes in PR B; until then the button e-mails
// CamperFlow with the choice. Managers only (the billing page checks it).

type AddonRow = { addon_key: string; enabled: boolean; trial_ends_at: string | null }

const card: React.CSSProperties = { padding: 'var(--space-4)', border: '1px solid rgb(var(--border))', borderRadius: 'var(--radius)', display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }
const muted: React.CSSProperties = { fontSize: 13, color: 'rgb(var(--muted))', margin: 0 }

export default function YourPlan() {
  const t = useTranslations('yourPlan')
  const locale = useLocale()
  const supabase = useMemo(() => createClient(), [])
  const [status, setStatus] = useState<BillingStatus | null>(null)
  const [addons, setAddons] = useState<AddonRow[]>([])
  const [plan, setPlan] = useState<PlanKey>('core')
  const [pick, setPick] = useState<Record<PaidAddon, boolean>>({ online_booking: true, digital_contracts: true })
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let alive = true
    ;(async () => {
      const { data: s, error } = await supabase.rpc('my_billing_status')
      if (!alive) return
      if (error || !s) { setFailed(true); return }
      const st = s as BillingStatus
      const { data: { user } } = await supabase.auth.getUser()
      const companyId = user
        ? ((await supabase.from('staff_profiles').select('company_id').eq('auth_user_id', user.id).maybeSingle()).data?.company_id as string | undefined) ?? null
        : null
      const [a, v, p] = await Promise.all([
        supabase.from('company_addons').select('addon_key, enabled, trial_ends_at').eq('company_id', companyId ?? '').in('addon_key', PAID_ADDONS as unknown as string[]),
        companyId ? supabase.from('vehicles').select('id', { count: 'exact', head: true }).eq('company_id', companyId) : Promise.resolve({ count: 0 }),
        companyId ? supabase.from('staff_profiles').select('id', { count: 'exact', head: true }).eq('company_id', companyId).eq('active', true) : Promise.resolve({ count: 0 }),
      ])
      if (!alive) return
      setStatus(st)
      setAddons(((a as { data: AddonRow[] | null }).data ?? []))
      setPlan(isPlanKey(st.plan) ? st.plan : smallestPlanFor(v.count ?? 0, p.count ?? 0) ?? 'pro')
    })().catch(() => { if (alive) setFailed(true) })
    return () => { alive = false }
  }, [supabase])

  if (failed) return <p role="alert" style={{ ...muted, color: 'rgb(var(--danger))' }} data-testid="your-plan-failed">{t('loadFailed')}</p>
  if (!status) return <p style={muted}>{t('loading')}</p>

  const money = (n: number) => new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 }).format(n)
  const date = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString(locale, { day: 'numeric', month: 'long', year: 'numeric' }) : '—')
  const total = monthlyTotal(plan, pick)
  const addonState = (key: PaidAddon) => {
    const row = addons.find((r) => r.addon_key === key)
    if (!row || !row.enabled) return { kind: 'off' as const, days: 0 }
    if (row.trial_ends_at) { const days = daysLeft(row.trial_ends_at); return days > 0 ? { kind: 'trial' as const, days } : { kind: 'off' as const, days: 0 } }
    return { kind: 'on' as const, days: 0 }
  }
  const stateText = (() => {
    switch (status.state) {
      case 'trial': return t('state.trial', { days: daysLeft(status.trial_ends_at), date: date(status.trial_ends_at) })
      case 'grace': return t('state.grace', { days: daysLeft(status.grace_ends_at), date: date(status.grace_ends_at) })
      case 'limited': return t('state.limited')
      case 'past_due': return t('state.pastDue')
      default: return status.exempt ? t('state.exempt') : t('state.active', { plan: status.plan ? t(`plans.${status.plan}`) : '—' })
    }
  })()
  const mail = `mailto:info@camperflow.io?subject=${encodeURIComponent(t('mailSubject'))}&body=${encodeURIComponent(t('mailBody', {
    plan: t(`plans.${plan}`), addons: PAID_ADDONS.filter((k) => pick[k]).map((k) => t(`addons.${k}`)).join(', ') || '—', total: money(total.total),
  }))}`

  return (
    <section data-testid="your-plan" data-state={status.state} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
      <h2 style={{ fontSize: 18, fontWeight: 600, margin: 0 }}>{t('title')}</h2>

      <div style={{ ...card, borderColor: status.state === 'limited' || status.state === 'past_due' ? 'rgb(var(--danger) / 0.5)' : 'rgb(var(--border))' }} data-testid="your-plan-state">
        <strong style={{ fontSize: 15 }}>{stateText}</strong>
        {(status.state === 'trial' || status.state === 'grace') && <p style={muted}>{t('trialHelp')}</p>}
      </div>

      <div style={card} data-testid="your-plan-addons">
        <strong style={{ fontSize: 14 }}>{t('addonsTitle')}</strong>
        {PAID_ADDONS.map((k) => {
          const s = addonState(k)
          return (
            <div key={k} data-testid={`your-plan-addon-${k}`} data-kind={s.kind} style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--space-2)', flexWrap: 'wrap', fontSize: 14 }}>
              <span>{t(`addons.${k}`)} <span style={muted}>· {t(`addonHelp.${k}`)}</span></span>
              <span style={{ fontWeight: 600 }}>{s.kind === 'trial' ? t('addonTrial', { days: s.days }) : t(`addonKind.${s.kind}`)}</span>
            </div>
          )
        })}
      </div>

      {!status.exempt && (
        <div style={card} data-testid="your-plan-picker">
          <strong style={{ fontSize: 14 }}>{t('pickTitle')}</strong>
          <div role="radiogroup" aria-label={t('pickTitle')} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 'var(--space-2)' }}>
            {PLAN_KEYS.map((k) => (
              <label key={k} data-testid={`your-plan-option-${k}`} style={{ ...card, cursor: 'pointer', borderColor: plan === k ? 'rgb(var(--brand))' : 'rgb(var(--border))', borderWidth: plan === k ? 2 : 1 }}>
                <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <input type="radio" name="plan" value={k} checked={plan === k} onChange={() => setPlan(k)} />
                  <strong>{t(`plans.${k}`)}</strong>
                </span>
                <span style={{ fontSize: 20, fontWeight: 700 }}>{money(PLAN_CATALOG[k].price)}<span style={muted}> {t('perMonth')}</span></span>
                <span style={muted}>{t('planLimits', { vans: PLAN_CATALOG[k].vehicles, staff: PLAN_CATALOG[k].staff })}</span>
              </label>
            ))}
          </div>
          {PAID_ADDONS.map((k) => (
            <label key={k} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14 }}>
              <input type="checkbox" checked={pick[k]} data-testid={`your-plan-pick-${k}`} onChange={(e) => setPick((p) => ({ ...p, [k]: e.target.checked }))} />
              {t(`addons.${k}`)} <span style={muted}>+{money(ADDON_PRICES[k][plan])} {t('perMonth')}</span>
            </label>
          ))}
          <p style={{ margin: 0, fontSize: 14 }} data-testid="your-plan-total" data-total={total.total}>
            {total.complete && <span data-testid="your-plan-complete" style={{ color: 'rgb(var(--success))', fontWeight: 600 }}>{t('completeSaving', { amount: money(ADDON_PRICES.online_booking[plan] + ADDON_PRICES.digital_contracts[plan] - ADDON_PRICES.complete[plan]) })} · </span>}
            {t('total', { total: money(total.total) })}
          </p>
          <p style={muted}>{t('vatNote')}</p>
          <div>
            <a href={mail} className="btn btn-primary" data-testid="your-plan-choose" style={{ textDecoration: 'none' }}>{t('choose')}</a>
          </div>
          <p style={muted}>{t('paySoon')}</p>
        </div>
      )}
    </section>
  )
}
