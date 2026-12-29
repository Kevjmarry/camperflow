'use client'

import { hint } from '@/lib/ui/hint'

import { useEffect, useMemo, useState } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { isPaying } from '@/lib/billing/stripePrices'
import { isDemoCompany } from '@/lib/demo/companies'
import {
  ADDON_PRICES, PAID_ADDONS, PLAN_CATALOG, PLAN_KEYS, TRIAL_DAYS, daysLeft, forInterval, isPlanKey, monthlyTotal, smallestPlanFor,
  type BillingInterval, type BillingStatus, type PaidAddon, type PlanKey,
} from '@/lib/billing/catalog'

// "Your plan" (plans & add-ons PR A, migration 160): trial / grace / limited state with days
// left, each paid add-on (on, trial, off) with its price at the chosen plan size, and a plan
// picker with the monthly total. PR B: Subscribe opens Stripe Checkout (trial days kept);
// a paying company updates its plan in place (prorated). Managers only (the billing page checks it).
// 2026-12-22: Monthly / Yearly switch (yearly = 10 months, prices *_yearly in Stripe).

type AddonRow = { addon_key: string; enabled: boolean; trial_ends_at: string | null }
// Demo companies (billing exempt) are shown as a new company on day 1 of its trial, with a
// presenter switch for the plan level (migration 164, demo_set_addons) and no payment.
type DemoLevel = 'complete' | 'standard' | 'online_booking' | 'digital_contracts'
const DEMO_LEVELS: Record<DemoLevel, { ob: boolean; dc: boolean }> = {
  complete: { ob: true, dc: true }, standard: { ob: false, dc: false },
  online_booking: { ob: true, dc: false }, digital_contracts: { ob: false, dc: true },
}

const card: React.CSSProperties = { padding: 'var(--space-4)', border: '1px solid rgb(var(--border))', borderRadius: 'var(--radius)', display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }
const muted: React.CSSProperties = { fontSize: 13, color: 'rgb(var(--muted))', margin: 0 }

export default function YourPlan() {
  const t = useTranslations('yourPlan')
  const tHint = useTranslations('hints')
  const locale = useLocale()
  const supabase = useMemo(() => createClient(), [])
  const [status, setStatus] = useState<BillingStatus | null>(null)
  const [addons, setAddons] = useState<AddonRow[]>([])
  const [plan, setPlan] = useState<PlanKey>('core')
  const [pick, setPick] = useState<Record<PaidAddon, boolean>>({ online_booking: false, digital_contracts: false }) // Kevin 2026-12-27: plan price first, add-ons ticked by choice
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [invoiceUrl, setInvoiceUrl] = useState<string | null>(null)
  const [notice, setNotice] = useState<'activating' | 'activated' | 'cancelled' | 'updating' | 'updated' | null>(null)
  const [reload, setReload] = useState(0)
  const [demo, setDemo] = useState(false)
  const [interval, setBillingInterval] = useState<BillingInterval>('month')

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
        companyId ? supabase.from('vehicles').select('id', { count: 'exact', head: true }).eq('company_id', companyId).eq('lifecycle_status', 'active') : Promise.resolve({ count: 0 }),
        companyId ? supabase.from('staff_profiles').select('id', { count: 'exact', head: true }).eq('company_id', companyId).eq('active', true).eq('is_support', false) : Promise.resolve({ count: 0 }),
      ])
      if (!alive) return
      const rows = ((a as { data: AddonRow[] | null }).data ?? [])
      setStatus(st)
      setAddons(rows)
      setDemo(st.exempt && isDemoCompany(companyId))
      setPlan(isPlanKey(st.plan) ? st.plan : smallestPlanFor(v.count ?? 0, p.count ?? 0) ?? 'pro')
      // Paying: the picker starts at what they pay for now.
      if (isPaying(st.subscription_status) && !st.exempt) {
        const paid = (k: PaidAddon) => rows.some((r) => r.addon_key === k && r.enabled && !r.trial_ends_at)
        setPick({ online_booking: paid('online_booking'), digital_contracts: paid('digital_contracts') })
        // ...and at the interval they pay by now.
        const info = await fetch('/api/billing/info').then((r) => (r.ok ? r.json() : null)).catch(() => null) as { interval?: string | null } | null
        if (alive && info?.interval === 'year') setBillingInterval('year')
      }
    })().catch(() => { if (alive) setFailed(true) })
    return () => { alive = false }
  }, [supabase, reload])

  // Back from Stripe Checkout: wait for the webhook to switch the company to paying.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get('checkout')
    if (q === 'cancelled') { setNotice('cancelled'); return }
    if (q !== 'success') return
    setNotice('activating')
    let alive = true
    let tries = 0
    const tick = async () => {
      const { data } = await supabase.rpc('my_billing_status')
      if (!alive) return
      if (data && isPaying((data as BillingStatus).subscription_status)) { setNotice('activated'); setReload((n) => n + 1); return }
      if (++tries < 20) setTimeout(tick, 3000)
    }
    void tick()
    return () => { alive = false }
  }, [supabase])

  if (failed) return <p role="alert" style={{ ...muted, color: 'rgb(var(--danger))' }} data-testid="your-plan-failed">{t('loadFailed')}</p>
  if (!status) return <p style={muted}>{t('loading')}</p>

  const money = (n: number) => new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 }).format(n)
  const date = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString(locale, { day: 'numeric', month: 'long', year: 'numeric' }) : '—')
  const total = monthlyTotal(plan, pick)
  const per = interval === 'year' ? t('perYear') : t('perMonth')
  const price = (monthly: number) => money(forInterval(monthly, interval))
  const demoTrialEnd = new Date(Date.now() + TRIAL_DAYS * 86400000).toISOString()
  const addonState = (key: PaidAddon) => {
    const row = addons.find((r) => r.addon_key === key)
    if (!row || !row.enabled) return { kind: 'off' as const, days: 0 }
    if (demo) return { kind: 'trial' as const, days: TRIAL_DAYS }
    if (row.trial_ends_at) { const days = daysLeft(row.trial_ends_at); return days > 0 ? { kind: 'trial' as const, days } : { kind: 'off' as const, days: 0 } }
    return { kind: 'on' as const, days: 0 }
  }
  const on = (k: PaidAddon) => addons.some((r) => r.addon_key === k && r.enabled)
  const demoLevel = (Object.keys(DEMO_LEVELS) as DemoLevel[]).find((l) => DEMO_LEVELS[l].ob === on('online_booking') && DEMO_LEVELS[l].dc === on('digital_contracts')) ?? 'complete'
  const setDemoLevel = async (l: DemoLevel) => {
    setBusy(true); setError(null)
    const { error } = await supabase.rpc('demo_set_addons', { p_online_booking: DEMO_LEVELS[l].ob, p_digital_contracts: DEMO_LEVELS[l].dc })
    setBusy(false)
    if (error) { setError('failed'); return }
    setReload((n) => n + 1)
  }
  const stateText = (() => {
    if (demo) return t('state.trial', { days: TRIAL_DAYS, date: date(demoTrialEnd) })
    switch (status.state) {
      case 'trial': return t('state.trial', { days: daysLeft(status.trial_ends_at), date: date(status.trial_ends_at) })
      case 'grace': return t('state.grace', { days: daysLeft(status.grace_ends_at), date: date(status.grace_ends_at) })
      case 'limited': return t('state.limited')
      case 'past_due': return t('state.pastDue')
      default: return status.exempt ? t('state.exempt') : t('state.active', { plan: status.plan ? t(`plans.${status.plan}`) : '—' })
    }
  })()
  const paying = isPaying(status.subscription_status)
  const keepsTrial = !paying && status.state === 'trial' && daysLeft(status.trial_ends_at) > 2
  const submit = async () => {
    setBusy(true); setError(null); setInvoiceUrl(null)
    try {
      const res = await fetch(paying ? '/api/billing/change' : '/api/billing/checkout', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ plan, addons: pick, interval, locale }),
      })
      const json = (await res.json().catch(() => ({}))) as { url?: string; error?: string; invoice_url?: string | null }
      if (!res.ok) { setError(json.error ?? 'failed'); setInvoiceUrl(json.invoice_url ?? null); setBusy(false); return }
      if (json.url) { window.location.assign(json.url); return }
      setNotice('updated'); setBusy(false); setReload((n) => n + 1)
    } catch { setError('failed'); setBusy(false) }
  }
  const errorText = (code: string) => (['exempt', 'prices_missing', 'prices_missing_yearly', 'already_subscribed', 'no_subscription', 'managers_only', 'payment_failed'].includes(code) ? t(`errors.${code}`) : t('errors.failed'))

  return (
    <section data-testid="your-plan" data-state={status.state} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
      <h2 style={{ fontSize: 18, fontWeight: 600, margin: 0 }}>{t('title')}</h2>
      {notice && (
        <p role="status" data-testid={`your-plan-notice-${notice}`} style={{ ...card, margin: 0, fontSize: 14, borderColor: notice === 'cancelled' ? 'rgb(var(--border))' : 'rgb(var(--success) / 0.5)' }}>
          {t(`notice.${notice}`)}
        </p>
      )}

      <div style={{ ...card, borderColor: status.state === 'limited' || status.state === 'past_due' ? 'rgb(var(--danger) / 0.5)' : 'rgb(var(--border))' }} data-testid="your-plan-state">
        <strong style={{ fontSize: 15 }}>{stateText}</strong>
        {(demo || status.state === 'trial' || status.state === 'grace') && <p style={muted}>{t('trialHelp')}</p>}
        {demo && <p style={muted} data-testid="your-plan-demo-note">{t('demo.note')}</p>}
      </div>

      {demo && (
        <div style={{ ...card, borderStyle: 'dashed' }} data-testid="your-plan-demo-switch" data-level={demoLevel}>
          <strong style={{ fontSize: 14 }}>{t('demo.switchTitle')}</strong>
          <p style={muted}>{t('demo.switchHelp')}</p>
          <div role="radiogroup" aria-label={t('demo.switchTitle')} style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
            {(Object.keys(DEMO_LEVELS) as DemoLevel[]).map((l) => (
              <button key={l} type="button" role="radio" aria-checked={demoLevel === l} disabled={busy}
                className={demoLevel === l ? 'btn btn-primary' : 'btn btn-secondary'} data-testid={`your-plan-demo-${l}`}
                onClick={() => void setDemoLevel(l)}>
                {t(`demo.levels.${l}`)}
              </button>
            ))}
          </div>
        </div>
      )}

      <div style={card} id="your-plan-addons" data-testid="your-plan-addons">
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

      {(!status.exempt || demo) && (
        <div style={card} data-testid="your-plan-picker">
          <strong style={{ fontSize: 14 }}>{t('pickTitle')}</strong>
          <div role="radiogroup" aria-label={t('interval.label')} data-testid="your-plan-interval" data-interval={interval} style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', alignItems: 'center' }}>
            {(['month', 'year'] as const).map((i) => (
              <button key={i} type="button" role="radio" aria-checked={interval === i} disabled={busy}
                className={interval === i ? 'btn btn-primary' : 'btn btn-secondary'} data-testid={`your-plan-interval-${i}`}
                onClick={() => setBillingInterval(i)}>
                {t(`interval.${i}`)}
              </button>
            ))}
            <span style={{ ...muted, color: 'rgb(var(--success))', fontWeight: 600 }}>{t('interval.saving')}</span>
          </div>
          <div role="radiogroup" aria-label={t('pickTitle')} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 'var(--space-2)' }}>
            {PLAN_KEYS.map((k) => (
              <label key={k} data-testid={`your-plan-option-${k}`} style={{ ...card, cursor: 'pointer', borderColor: plan === k ? 'rgb(var(--brand))' : 'rgb(var(--border))', borderWidth: plan === k ? 2 : 1 }}>
                <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <input type="radio" name="plan" value={k} checked={plan === k} onChange={() => setPlan(k)} />
                  <strong>{t(`plans.${k}`)}</strong>
                </span>
                <span style={{ fontSize: 20, fontWeight: 700 }}>{price(PLAN_CATALOG[k].price)}<span style={muted}> {per}</span></span>
                <span style={muted}>{t('planLimits', { vans: PLAN_CATALOG[k].vehicles, staff: PLAN_CATALOG[k].staff })}</span>
              </label>
            ))}
          </div>
          {PAID_ADDONS.map((k) => (
            <label key={k} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14 }}>
              <input type="checkbox" checked={pick[k]} data-testid={`your-plan-pick-${k}`} onChange={(e) => setPick((p) => ({ ...p, [k]: e.target.checked }))} />
              {t(`addons.${k}`)} <span style={muted}>+{price(ADDON_PRICES[k][plan])} {per}</span>
            </label>
          ))}
          <p style={{ margin: 0, fontSize: 14 }} data-testid="your-plan-total" data-total={forInterval(total.total, interval)}>
            {total.complete && <span data-testid="your-plan-complete" style={{ color: 'rgb(var(--success))', fontWeight: 600 }}>{t('completeSaving', { amount: price(ADDON_PRICES.online_booking[plan] + ADDON_PRICES.digital_contracts[plan] - ADDON_PRICES.complete[plan]) })} · </span>}
            {interval === 'year' ? t('totalYear', { total: money(forInterval(total.total, 'year')), monthly: money(total.total * 12) }) : t('total', { total: money(total.total) })}
          </p>
          <p style={muted}>{t('vatNote')}</p>
          <div>
            <button {...hint(tHint('planSubmit'))} type="button" className="btn btn-primary" disabled={busy || demo} onClick={submit}
              data-testid={paying ? 'your-plan-update' : 'your-plan-subscribe'}>
              {busy ? t('working') : paying ? t('update') : t('choose')}
            </button>
          </div>
          {error && <p role="alert" data-testid="your-plan-error" data-error={error} style={{ ...muted, color: 'rgb(var(--danger))' }}>{errorText(error)}{invoiceUrl && <> <a href={invoiceUrl} target="_blank" rel="noopener noreferrer" data-testid="your-plan-invoice-link">{t('payInvoice')}</a></>}</p>}
          <p style={muted} data-testid="your-plan-pay-note">{demo ? t('demo.noPayment') : paying ? t('updateNote') : keepsTrial ? t('keepTrial', { date: date(status.trial_ends_at) }) : t('payNow')}</p>
        </div>
      )}
    </section>
  )
}
