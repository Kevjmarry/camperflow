'use client'

import { useEffect, useMemo, useState } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { cleanIban, isValidIban } from '@/lib/payments/qr'
import { useSectionSave } from './SaveRegistry'
import { hint } from '@/lib/ui/hint'

// Guest payments (migrations 161/162), on the Company page (Payments tab, #payments): the
// company's own payment terms. Saves only these company_settings columns, scoped to the company
// (RLS lets managers write company_settings). The connected Stripe account is set only by the
// server after Stripe onboarding (/api/staff/payments/connect). The card cost warning is for staff
// only: guests see a plain "Pay by card" button. Saved by the page's one Save button (SaveRegistry).

const COLS = 'payments_enabled, payment_iban, payment_bic, payment_account_name, payment_first_kind, payment_first_value, payment_first_due_days, payment_default_method, payment_own_invoice, payment_invoice_email, deposit_method, deposit_amount, deposit_due_days, deposit_home_countries, deposit_foreign_amount, deposit_return_days, deposit_return_working_days, payment_auto_balance, payment_card_enabled, payment_card_scope, voucher_card_enabled, final_payment_due_days, final_payment_urgent_days'

type Form = {
  enabled: boolean; iban: string; bic: string; accountName: string
  firstKind: string; firstValue: string; firstDueDays: string; defaultMethod: string
  ownInvoice: boolean; invoiceEmail: string
  depositMethod: string; depositAmount: string; depositDueDays: string
  /** Migration 192: a higher deposit for guests from outside these countries (ISO codes, "SK, AT"). */
  depositForeign: string; depositHome: string
  depositReturnDays: string; depositReturnWorking: boolean
  autoBalance: boolean; cardEnabled: boolean; cardScope: string; voucherCard: boolean
}

const label: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 4, fontSize: 14 }
const grid: React.CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(200px, 100%), 1fr))', gap: 'var(--space-3)' }
const check: React.CSSProperties = { display: 'flex', gap: 'var(--space-2)', alignItems: 'flex-start', fontSize: 14 }

export default function PaymentSettings({ companyId, isAdmin, balanceDays, payInFullDays, onEnabledChange }: {
  companyId: string; isAdmin: boolean
  /** Live values from the Reminders section of the same page (unsaved edits included). */
  balanceDays?: number | null; payInFullDays?: number | null
  /** Tells the page whether payments are switched on, so it keeps the balance days visible. */
  onEnabledChange?: (on: boolean) => void
}) {
  const t = useTranslations('paymentSettings')
  const tHint = useTranslations('hints')
  const locale = useLocale()
  const supabase = useMemo(() => createClient(), [])
  const [f, setF] = useState<Form | null>(null)
  // The form as last loaded or saved: anything different is an unsaved change.
  const [base, setBase] = useState<string | null>(null)
  const [days, setDays] = useState<{ balance: number | null; full: number | null }>({ balance: null, full: null })
  const [connect, setConnect] = useState<string>('none')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => {
    let alive = true
    void (async () => {
      const [{ data: s }, { data: c }] = await Promise.all([
        supabase.from('company_settings').select(COLS).eq('id', companyId).maybeSingle(),
        supabase.from('companies').select('stripe_connect_status').eq('id', companyId).maybeSingle(),
      ])
      if (!alive) return
      const r = (s ?? {}) as Record<string, unknown>
      const str = (v: unknown) => (v == null ? '' : String(v))
      const loaded: Form = {
        enabled: r.payments_enabled === true, iban: str(r.payment_iban), bic: str(r.payment_bic), accountName: str(r.payment_account_name),
        firstKind: str(r.payment_first_kind) || 'percent', firstValue: str(r.payment_first_value ?? 50), firstDueDays: str(r.payment_first_due_days ?? 3),
        defaultMethod: str(r.payment_default_method) || 'transfer',
        ownInvoice: r.payment_own_invoice === true, invoiceEmail: str(r.payment_invoice_email),
        depositMethod: str(r.deposit_method) || 'none', depositAmount: str(r.deposit_amount), depositDueDays: str(r.deposit_due_days ?? 7),
        depositForeign: str(r.deposit_foreign_amount), depositHome: Array.isArray(r.deposit_home_countries) ? (r.deposit_home_countries as string[]).join(', ') : '',
        depositReturnDays: str(r.deposit_return_days), depositReturnWorking: r.deposit_return_working_days !== false,
        autoBalance: r.payment_auto_balance !== false, cardEnabled: r.payment_card_enabled === true, cardScope: str(r.payment_card_scope) || 'non_eu', voucherCard: r.voucher_card_enabled === true,
      }
      setF(loaded)
      setBase(JSON.stringify(loaded))
      setDays({ balance: r.final_payment_due_days == null ? null : Number(r.final_payment_due_days), full: r.final_payment_urgent_days == null ? null : Number(r.final_payment_urgent_days) })
      setConnect(str((c as { stripe_connect_status?: unknown } | null)?.stripe_connect_status) || 'none')
      // Back from Stripe onboarding: the server checks the account and stores its status.
      const q = new URLSearchParams(window.location.search)
      if (q.get('connect') === 'return') {
        const res = await fetch('/api/staff/payments/connect', { method: 'GET' }).catch(() => null)
        const j = res ? ((await res.json().catch(() => ({}))) as { status?: string }) : {}
        if (alive && j.status) setConnect(j.status)
      }
    })()
    return () => { alive = false }
  }, [supabase, companyId])

  useEffect(() => { if (f) onEnabledChange?.(f.enabled) }, [f, onEnabledChange])

  const dirty = !!f && base !== null && JSON.stringify(f) !== base
  useSectionSave('payments', isAdmin && dirty, save)

  if (!f) return <div id="payments" data-testid="payment-settings" data-loaded="false" />
  const balance = balanceDays !== undefined ? balanceDays : days.balance
  const full = payInFullDays !== undefined ? payInFullDays : days.full
  const set = (patch: Partial<Form>) => { setF({ ...f, ...patch }); setMsg(null) }
  const ro = !isAdmin || busy

  async function save(): Promise<boolean> {
    if (!f) return true
    setMsg(null)
    const iban = cleanIban(f.iban)
    if (f.enabled && f.defaultMethod === 'transfer' && !isValidIban(iban)) { setMsg({ ok: false, text: t('errors.iban') }); return false }
    const firstValue = Number(f.firstValue.replace(',', '.'))
    if (f.firstKind !== 'full' && !(firstValue > 0 && (f.firstKind !== 'percent' || firstValue <= 100))) { setMsg({ ok: false, text: t('errors.first') }); return false }
    const intIn = (v: string, min: number, max: number) => { const n = Number(v); return Number.isInteger(n) && n >= min && n <= max ? n : null }
    const firstDue = intIn(f.firstDueDays, 0, 60)
    const depositDue = intIn(f.depositDueDays, 0, 60)
    if (firstDue === null || depositDue === null) { setMsg({ ok: false, text: t('errors.days') }); return false }
    // Kevin 2026-12-14: "returned within … days" sits under the deposit (it was in Guest content only).
    const returnDays = f.depositReturnDays.trim() === '' ? null : intIn(f.depositReturnDays.trim(), 0, 90)
    if (f.depositReturnDays.trim() !== '' && returnDays === null) { setMsg({ ok: false, text: t('errors.depositReturn') }); return false }
    const deposit = f.depositAmount.trim() === '' ? null : Number(f.depositAmount.replace(',', '.'))
    if (deposit !== null && !(deposit >= 0 && deposit <= 100000)) { setMsg({ ok: false, text: t('errors.deposit') }); return false }
    if (f.invoiceEmail.trim() && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.invoiceEmail.trim())) { setMsg({ ok: false, text: t('errors.email') }); return false }
    // Migration 192: deposit by guest country.
    const foreign = f.depositForeign.trim() === '' ? null : Number(f.depositForeign.replace(',', '.'))
    const home = [...new Set(f.depositHome.toUpperCase().split(/[\s,;]+/).filter(Boolean))]
    if ((foreign !== null && !(foreign >= 0 && foreign <= 100000)) || home.some((c) => !/^[A-Z]{2}$/.test(c)) || (foreign !== null && !home.length)) {
      setMsg({ ok: false, text: t('errors.depositCountry') }); return false
    }
    // A deposit "by bank transfer" needs guest payments on (no IBAN or payment request reaches the guest
    // otherwise): with payments off it is saved as "at handover" (settings audit fix 5 follow-up).
    const depositMethod = !f.enabled && f.depositMethod === 'transfer' ? 'handover' : f.depositMethod
    const next = depositMethod === f.depositMethod ? f : { ...f, depositMethod }
    setBusy(true)
    const saved = JSON.stringify(next)
    const { data, error } = await supabase.from('company_settings').update({
      payments_enabled: f.enabled, payment_iban: iban || null, payment_bic: f.bic.trim().toUpperCase() || null,
      payment_account_name: f.accountName.trim() || null,
      payment_first_kind: f.firstKind, payment_first_value: f.firstKind === 'full' ? (firstValue > 0 ? firstValue : 50) : firstValue, payment_first_due_days: firstDue,
      payment_default_method: f.defaultMethod, payment_own_invoice: f.ownInvoice, payment_invoice_email: f.invoiceEmail.trim() || null,
      deposit_method: depositMethod, deposit_amount: deposit, deposit_due_days: depositDue,
      deposit_foreign_amount: foreign, deposit_home_countries: home,
      deposit_return_days: returnDays, deposit_return_working_days: f.depositReturnWorking,
      payment_auto_balance: f.autoBalance, payment_card_enabled: f.cardEnabled, payment_card_scope: f.cardScope, voucher_card_enabled: f.voucherCard,
    }).eq('id', companyId).select('id')
    setBusy(false)
    if (error || !data?.length) { setMsg({ ok: false, text: t('errors.save') }); return false }
    if (next !== f) setF(next)
    setBase(saved)
    setMsg({ ok: true, text: t('saved') })
    return true
  }

  async function startConnect() {
    setBusy(true); setMsg(null)
    const res = await fetch('/api/staff/payments/connect', { method: 'POST' }).catch(() => null)
    const j = res ? ((await res.json().catch(() => ({}))) as { url?: string; error?: string }) : {}
    setBusy(false)
    if (j.url) { window.location.href = j.url; return }
    setMsg({ ok: false, text: t.has(`errors.${j.error}`) ? t(`errors.${j.error}`) : t('errors.connect') })
  }

  return (
    <div id="payments" data-testid="payment-settings" data-loaded="true" data-dirty={dirty ? 'true' : 'false'} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
      <div>
        <h2 style={{ fontSize: '20px', marginBottom: 'var(--space-2)', color: 'rgb(var(--text))' }}>{t('title')}</h2>
        <p className="helper-text">{t('helper')}</p>
      </div>

      <label style={check}>
        <input type="checkbox" checked={f.enabled} disabled={ro} data-testid="pay-enabled" onChange={(e) => set({ enabled: e.target.checked })} />
        <span><strong>{t('enabled')}</strong><br /><span className="helper-text">{t('enabledHelp')}</span></span>
      </label>

      {f.enabled && (
        <>
          <fieldset disabled={ro} style={{ border: 0, padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
            <h3 style={{ fontSize: 16, margin: 0 }}>{t('bankTitle')}</h3>
            <div style={grid}>
              <label style={label}>{t('iban')}<input className="input" value={f.iban} data-testid="pay-iban" onChange={(e) => set({ iban: e.target.value })} /></label>
              <label style={label}>{t('bic')}<input className="input" value={f.bic} data-testid="pay-bic" onChange={(e) => set({ bic: e.target.value })} /></label>
              <label style={label}>{t('accountName')}<input className="input" value={f.accountName} data-testid="pay-account-name" onChange={(e) => set({ accountName: e.target.value })} /></label>
            </div>

            <h3 style={{ fontSize: 16, margin: 0 }}>{t('termsTitle')}</h3>
            <div style={grid}>
              <label style={label}>{t('firstKind')}
                <select className="input" value={f.firstKind} data-testid="pay-first-kind" onChange={(e) => set({ firstKind: e.target.value })}>
                  <option value="percent">{t('firstKinds.percent')}</option>
                  <option value="fixed">{t('firstKinds.fixed')}</option>
                  <option value="full">{t('firstKinds.full')}</option>
                </select>
              </label>
              {f.firstKind !== 'full' && (
                <label style={label}>{f.firstKind === 'percent' ? t('firstPercent') : t('firstFixed')}
                  <input className="input" inputMode="decimal" value={f.firstValue} data-testid="pay-first-value" onChange={(e) => set({ firstValue: e.target.value })} />
                </label>
              )}
              <label style={label}>{t('firstDueDays')}
                <input className="input" type="number" min={0} max={60} value={f.firstDueDays} data-testid="pay-first-due" onChange={(e) => set({ firstDueDays: e.target.value })} />
              </label>
              <label style={label}>{t('defaultMethod')}
                <select className="input" value={f.defaultMethod} data-testid="pay-default-method" onChange={(e) => set({ defaultMethod: e.target.value })}>
                  <option value="transfer">{t('methods.transfer')}</option>
                  <option value="cash">{t('methods.cash')}</option>
                </select>
              </label>
            </div>
            <p className="helper-text" data-testid="pay-balance-note">
              {t('balanceNote', { days: balance ?? 30 })}{' '}
              {full ? t('fullNote', { days: full }) : ''}{' '}
              <a href="#reminders">{t('changeDays')}</a>
            </p>
            <label style={check}>
              <input type="checkbox" checked={f.autoBalance} data-testid="pay-auto-balance" onChange={(e) => set({ autoBalance: e.target.checked })} />
              <span>{t('autoBalance')}<br /><span className="helper-text">{t('autoBalanceHelp')}</span></span>
            </label>

            <h3 style={{ fontSize: 16, margin: 0 }}>{t('invoiceTitle')}</h3>
            <label style={check}>
              <input type="checkbox" checked={f.ownInvoice} data-testid="pay-own-invoice" onChange={(e) => set({ ownInvoice: e.target.checked })} />
              <span>{t('ownInvoice')}<br /><span className="helper-text">{t('ownInvoiceHelp')}</span></span>
            </label>
            {!f.ownInvoice && (
              <label style={{ ...label, maxWidth: 360 }}>{t('invoiceEmail')}
                <input className="input" type="email" value={f.invoiceEmail} data-testid="pay-invoice-email" onChange={(e) => set({ invoiceEmail: e.target.value })} />
                <span className="helper-text">{t('invoiceEmailHelp')}</span>
              </label>
            )}

            <h3 style={{ fontSize: 16, margin: 0 }}>{t('cardTitle')}</h3>
            <div role="note" data-testid="pay-card-warning" style={{ padding: 'var(--space-3)', borderRadius: 'var(--radius)', background: 'rgb(var(--warning) / 0.12)', border: '1px solid rgb(var(--warning) / 0.4)', fontSize: 14 }}>
              {t('cardWarning')}
            </div>
            <label style={check}>
              <input type="checkbox" checked={f.cardEnabled} data-testid="pay-card-enabled" onChange={(e) => set({ cardEnabled: e.target.checked })} />
              <span>{t('cardEnabled')}</span>
            </label>
            {f.cardEnabled && (
              <label style={{ ...label, maxWidth: 360 }}>{t('cardScope')}
                <select className="input" value={f.cardScope} data-testid="pay-card-scope" onChange={(e) => set({ cardScope: e.target.value })}>
                  <option value="non_eu">{t('cardScopes.non_eu')}</option>
                  <option value="all">{t('cardScopes.all')}</option>
                </select>
              </label>
            )}
            {f.cardEnabled && (
              <label style={check}>
                <input type="checkbox" checked={f.voucherCard} data-testid="pay-card-vouchers" onChange={(e) => set({ voucherCard: e.target.checked })} />
                <span>{t('voucherCard')}<span className="helper-text" style={{ display: 'block' }}>{t('voucherCardHelp')}</span></span>
              </label>
            )}
          </fieldset>
          {f.cardEnabled && (
            <div style={{ display: 'flex', gap: 'var(--space-3)', alignItems: 'center', flexWrap: 'wrap' }} data-testid="pay-connect" data-status={connect}>
              <span style={{ fontSize: 14 }}>{t(`connect.${connect === 'active' || connect === 'pending' ? connect : 'none'}`)}</span>
              {isAdmin && connect !== 'active' && (
                <button type="button" className="btn btn-secondary" disabled={busy} onClick={startConnect} data-testid="pay-connect-start" {...hint(tHint('stripeConnect'))}>
                  {connect === 'pending' ? t('connect.continue') : t('connect.start')}
                </button>
              )}
            </div>
          )}
          {f.cardEnabled && connect !== 'active' && (
            <div data-testid="pay-connect-help" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', fontSize: 14 }}>
              {connect === 'pending'
                ? <p className="helper-text" data-testid="pay-connect-pending-help" style={{ margin: 0 }}>{t('connectGuide.pending')}</p>
                : (
                  <details data-testid="pay-connect-guide" open
                    style={{ padding: 'var(--space-3)', borderRadius: 'var(--radius)', border: '1px solid rgb(var(--border))' }}>
                    <summary style={{ cursor: 'pointer', fontWeight: 600 }}>{t('connectGuide.summary')}</summary>
                    <p style={{ margin: 'var(--space-2) 0' }}>{t('connectGuide.intro')}</p>
                    <ol data-testid="pay-connect-guide-items" style={{ margin: 0, paddingLeft: 'var(--space-5)', display: 'flex', flexDirection: 'column', gap: 4 }}>
                      {(t.raw('connectGuide.items') as string[]).map((item) => <li key={item}>{item}</li>)}
                    </ol>
                    <p className="helper-text" style={{ margin: 'var(--space-2) 0 0' }}>{t('connectGuide.after')}</p>
                  </details>
                )}
              <p className="helper-text" data-testid="pay-connect-stuck" style={{ margin: 0 }}>
                {t.rich('connectGuide.stuck', { mail: (chunks) => <a href="mailto:info@camperflow.io">{chunks}</a> })}
              </p>
            </div>
          )}
        </>
      )}
      {/* Settings audit fix 5: the deposit is set here even with guest payments off (it was inside
          the payments block, so Guest content kept a second editor). Bank transfer needs payments on. */}
      <fieldset disabled={ro} data-testid="pay-deposit" id="deposit-settings" style={{ border: 0, padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
      <h3 style={{ fontSize: 16, margin: 0 }}>{t('depositTitle')}</h3>
      <div style={grid}>
        <label style={label}>{t('depositMethod')}
          <select className="input" value={f.depositMethod} data-testid="pay-deposit-method" onChange={(e) => set({ depositMethod: e.target.value })}>
            <option value="none">{t('depositMethods.none')}</option>
            <option value="handover">{t('depositMethods.handover')}</option>
            {(f.enabled || f.depositMethod === 'transfer') && <option value="transfer">{t('depositMethods.transfer')}</option>}
          </select>
        </label>
        {f.depositMethod !== 'none' && (
          <label style={label}>{t('depositAmount')}
            <input className="input" inputMode="decimal" value={f.depositAmount} data-testid="pay-deposit-amount" onChange={(e) => set({ depositAmount: e.target.value })} />
          </label>
        )}
        {f.depositMethod !== 'none' && (
          <label style={label}>{t('depositForeign')}
            <input className="input" inputMode="decimal" value={f.depositForeign} data-testid="pay-deposit-foreign" placeholder="—"
              onChange={(e) => set({ depositForeign: e.target.value })} />
          </label>
        )}
        {f.depositMethod !== 'none' && f.depositForeign.trim() !== '' && (
          <label style={label}>{t('depositHome')}
            <input className="input" value={f.depositHome} data-testid="pay-deposit-home" placeholder="SK, AT" autoCapitalize="characters"
              onChange={(e) => set({ depositHome: e.target.value })} />
            <span style={{ fontSize: 12, color: 'rgb(var(--muted))' }}>{t('depositHomeHelp')}</span>
          </label>
        )}
        {f.depositMethod === 'transfer' && (
          <label style={label}>{t('depositDueDays')}
            <input className="input" type="number" min={0} max={60} value={f.depositDueDays} data-testid="pay-deposit-due" onChange={(e) => set({ depositDueDays: e.target.value })} />
          </label>
        )}
        {f.depositMethod !== 'none' && (
          <div style={label} data-testid="pay-deposit-return">
            <label style={label}>{t('depositReturnDays')}
              <input className="input" type="number" min={0} max={90} step={1} inputMode="numeric" value={f.depositReturnDays} data-testid="pay-deposit-return-days"
                onChange={(e) => set({ depositReturnDays: e.target.value })} />
            </label>
            <label style={check}>
              <input type="checkbox" checked={f.depositReturnWorking} data-testid="pay-deposit-return-working" onChange={(e) => set({ depositReturnWorking: e.target.checked })} />
              <span>{t('depositReturnWorking')}</span>
            </label>
            <span className="helper-text">{t('depositReturnHelp')}</span>
          </div>
        )}
      </div>
        <p className="helper-text" data-testid="pay-deposit-per-van" style={{ margin: 0 }}>{t.rich('depositPerVan', { vans: (chunks) => <a href={`/${locale}/staff/vehicles`} data-testid="pay-deposit-vans-link" {...hint(tHint('stVansLink'))}>{chunks}</a> })}</p>
      </fieldset>


      {msg && <span role="status" data-testid="pay-msg" style={{ fontSize: 14, color: msg.ok ? 'rgb(var(--success))' : 'rgb(var(--danger))' }}>{msg.text}</span>}
    </div>
  )
}
