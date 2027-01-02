'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { appNow } from '@/lib/time/appNow'
import { useLocale, useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { formatMoney } from '@/lib/booking/pricing'
import { expiresSoon, voucherState, type VoucherState } from '@/lib/vouchers/state'
import { useConfirm } from "@/components/ui/useConfirm";
import { locales, localeNames, type Locale } from '@/i18n'
import { fillTranslations, type I18nText } from '@/lib/i18n/autoTranslate'
import { hint } from '@/lib/ui/hint'

// Gift vouchers V1 (migration 181), on Pricing → Vouchers. Settings (on/off, minimum amount,
// months valid, VAT handling, terms printed on the voucher), then the vouchers sold: create one,
// mark it paid (the PDF is e-mailed for e-mail delivery), download / send the PDF again, mark it
// posted, mark the tax invoice sent, cancel an unused one. Reads under RLS (own company); every
// change goes through /api/staff/vouchers (managers; the database functions check).

interface Voucher {
  id: string; number: string; code: string; amount: number; currency: string; status: 'pending_payment' | 'active' | 'cancelled'
  buyer_name: string; buyer_email: string | null; recipient_name: string | null; delivery: 'email' | 'post'
  postal_address: string | null; expires_at: string | null; emailed_at: string | null; sent_at: string | null
  invoice_status: 'none' | 'to_send' | 'sent'; created_at: string; source: string
}

interface Draft {
  amount: string; buyerName: string; buyerEmail: string; buyerPhone: string; recipientName: string; message: string
  delivery: 'email' | 'post'; postalAddress: string; locale: string; note: string
}

const LOCALES = ['en', 'de', 'sk', 'cs', 'pl']
const COLS = 'id, number, code, amount, currency, status, buyer_name, buyer_email, recipient_name, delivery, postal_address, expires_at, emailed_at, sent_at, invoice_status, created_at, source'
const field: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 4, fontSize: 14 }
const muted: React.CSSProperties = { fontSize: 13, color: 'rgb(var(--muted))', margin: 0 }
const row: React.CSSProperties = { display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', alignItems: 'center' }

export default function VouchersSection({ companyId, isAdmin, currency, onlineBooking = true }: { companyId: string; isAdmin: boolean; currency: string; onlineBooking?: boolean }) {
  const t = useTranslations('vouchers')
  const tHint = useTranslations('hints')
  const [confirmDialog, askConfirm] = useConfirm()
  const lang = useLocale()
  const supabase = useMemo(() => createClient(), [])
  const [loaded, setLoaded] = useState(false)
  const [enabled, setEnabled] = useState(false)
  const [inWidget, setInWidget] = useState(false)
  const [minAmount, setMinAmount] = useState('100')
  // 223 (Kevin 2026-12-26): no minimum = 0 in the database.
  const [noMin, setNoMin] = useState(false)
  // 228: quick amounts on the widget's voucher form, as typed ("100, 250, 500"); empty = the default.
  const [presets, setPresets] = useState('')
  const [months, setMonths] = useState('12')
  const [vatMode, setVatMode] = useState<'single' | 'multi'>('multi')
  const [terms, setTerms] = useState('')
  // 224 (Kevin 2026-12-26): the terms in every widget language, translated on save from the language they are written in.
  const [termsLang, setTermsLang] = useState<Locale>('en')
  const [termsI18n, setTermsI18n] = useState<I18nText>({})
  const [settingsMsg, setSettingsMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [list, setList] = useState<Voucher[]>([])
  const [used, setUsed] = useState<Record<string, number>>({})
  const [search, setSearch] = useState('')
  const [draft, setDraft] = useState<Draft | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [payFor, setPayFor] = useState<string | null>(null)
  const [payMethod, setPayMethod] = useState('transfer')
  // Real clock on the first render (as on the server); the company clock is set after loading (React #418).
  const [today, setToday] = useState(() => new Date().toLocaleDateString('en-CA'))

  const load = useCallback(async () => {
    const [{ data: s }, { data: v }, { data: p }] = await Promise.all([
      supabase.from('company_settings').select('vouchers_enabled, voucher_widget_enabled, voucher_min_amount, voucher_validity_months, voucher_vat_mode, voucher_terms, voucher_terms_i18n, voucher_presets, default_guest_language').eq('id', companyId).maybeSingle(),
      supabase.from('vouchers').select(COLS).eq('company_id', companyId).order('created_at', { ascending: false }).limit(500),
      supabase.from('booking_payments').select('voucher_id, amount').eq('company_id', companyId).eq('kind', 'voucher').neq('status', 'cancelled'),
    ])
    if (s) {
      setEnabled(Boolean(s.vouchers_enabled))
      setInWidget(Boolean(s.voucher_widget_enabled))
      setMinAmount(String(Number(s.voucher_min_amount ?? 100) || 100))
      setNoMin(Number(s.voucher_min_amount) === 0)
      setPresets(Array.isArray(s.voucher_presets) ? (s.voucher_presets as number[]).map(Number).join(', ') : '')
      setMonths(String(s.voucher_validity_months ?? 12))
      setVatMode(s.voucher_vat_mode === 'single' ? 'single' : 'multi')
      setTerms(String(s.voucher_terms ?? ''))
      const i18n = (s.voucher_terms_i18n && typeof s.voucher_terms_i18n === 'object' ? s.voucher_terms_i18n : {}) as I18nText
      setTermsI18n(i18n)
      const guest = String(s.default_guest_language ?? '').toLowerCase()
      const written = locales.find((l) => i18n[l] && i18n[l] === s.voucher_terms)
      setTermsLang(written ?? ((locales as readonly string[]).includes(guest) ? guest as Locale : 'en'))
    }
    setList(((v ?? []) as Record<string, unknown>[]).map((r) => ({ ...(r as unknown as Voucher), amount: Number(r.amount) })))
    const u: Record<string, number> = {}
    for (const r of (p ?? []) as { voucher_id: string; amount: number }[]) u[r.voucher_id] = (u[r.voucher_id] ?? 0) + Number(r.amount)
    setUsed(u)
    setToday(appNow().toLocaleDateString('en-CA'))
    setLoaded(true)
  }, [supabase, companyId])

  useEffect(() => { void load() }, [load])

  const money = (n: number, cur = currency) => formatMoney(n, cur, lang)

  const saveSettings = async () => {
    const min = Number(minAmount.replace(',', '.'))
    const m = Math.floor(Number(months))
    if ((!noMin && !(min > 0)) || !(m >= 1 && m <= 60)) { setSettingsMsg({ ok: false, text: t('errors.values') }); return }
    const presetParts = presets.split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean)
    const presetList = presetParts.map((x) => Math.round(Number(x.replace(',', '.')) * 100) / 100)
    if (presetList.length > 4 || presetList.some((n) => !(n > 0 && n <= 100000))) { setSettingsMsg({ ok: false, text: t('errors.presets') }); return }
    setBusy(true); setSettingsMsg(null)
    const text = terms.trim().slice(0, 2000)
    // Translate when the text or its language changed, or a language is still missing.
    let i18n: I18nText | null = null
    let translateFailed = false
    if (text) {
      const fresh = termsI18n[termsLang] !== text || locales.some((l) => !termsI18n[l]?.trim())
      if (fresh) {
        const tr = await fillTranslations([{ [termsLang]: text }], termsLang, true)
        i18n = tr.fields[0]
        translateFailed = !!tr.error
      } else i18n = termsI18n
    }
    const { data, error } = await supabase.from('company_settings')
      .update({ vouchers_enabled: enabled, voucher_widget_enabled: inWidget, voucher_min_amount: noMin ? 0 : Math.round(min * 100) / 100, voucher_validity_months: m,
                voucher_vat_mode: vatMode, voucher_terms: text || null, voucher_terms_i18n: i18n,
                voucher_presets: presetList.length ? presetList : null })
      .eq('id', companyId).select('id')
    setBusy(false)
    if (!error && data?.length) setTermsI18n(i18n ?? {})
    setSettingsMsg(error || !data?.length ? { ok: false, text: t('errors.save') } : { ok: true, text: translateFailed ? t('termsTranslateFailed') : t('saved') })
  }

  const errText = (code: string) => (t.has(`errors.${code}`) ? t(`errors.${code}`, { min: money(Number(minAmount) || 0) }) : t('errors.failed'))

  const post = async (url: string, body: unknown, okText: (j: Record<string, unknown>) => string) => {
    setBusy(true); setMsg(null)
    try {
      const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      const j = (await res.json().catch(() => ({}))) as Record<string, unknown>
      if (!res.ok) { setMsg({ ok: false, text: errText(String(j.error ?? 'failed')) }); return false }
      setMsg({ ok: true, text: okText(j) })
      await load()
      return true
    } finally { setBusy(false) }
  }

  const create = async () => {
    if (!draft) return
    const ok = await post('/api/staff/vouchers', { ...draft, amount: draft.amount.replace(',', '.') },
      (j) => (j.emailed ? t('createdEmailed') : t('created')))
    if (ok) setDraft(null)
  }

  const act = (v: Voucher, action: string, extra: Record<string, unknown> = {}) =>
    post(`/api/staff/vouchers/${v.id}`, { action, ...extra }, (j) => {
      if (action === 'paid') return j.emailed ? t('paidEmailed') : t('paid')
      if (action === 'resend') return j.emailed ? t('resent') : t('errors.email')
      return t('saved')
    })

  const q = search.trim().toLowerCase()
  const shown = q
    ? list.filter((v) => [v.number, v.code, v.buyer_name, v.buyer_email ?? '', v.recipient_name ?? ''].some((s) => s.toLowerCase().includes(q)))
    : list
  const disabled = !isAdmin || busy || !loaded

  return (
    <>
      {confirmDialog}
      <section id="vouchers-settings" data-testid="vouchers-settings" data-loaded={loaded ? 'true' : 'false'}
        style={{ border: '1px solid rgb(var(--border))', borderRadius: 'var(--radius)' }}>
        <div style={{ padding: 'var(--space-5) var(--space-6)', borderBottom: '1px solid rgb(var(--border))' }}>
          <h2 style={{ fontSize: 16, fontWeight: 600, color: 'rgb(var(--text))', margin: 0 }}>{t('title')}</h2>
          <p style={{ fontSize: 14, color: 'rgb(var(--muted))', margin: 'var(--space-2) 0 0', lineHeight: 1.5 }}>{t('helper')}</p>
        </div>
        <div style={{ padding: 'var(--space-6)', display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', fontSize: 14, fontWeight: 500 }}>
            <input type="checkbox" checked={enabled} disabled={disabled} onChange={(e) => { setEnabled(e.target.checked); setSettingsMsg(null) }} data-testid="vouchers-enabled" />
            {t('enabled')}
          </label>
          {/* 222 (Kevin 2026-12-26): no separate widget switch: with vouchers on, every widget sells them. */}
          <p className="helper-text" data-testid="vouchers-in-widget-note" style={{ margin: 0 }}>{onlineBooking ? t('inWidgetAuto') : t('inWidgetAddon')}</p>
          <div style={{ display: 'flex', gap: 'var(--space-5)', flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <label style={field}>{t('minAmount', { currency })}
                <input className="input" type="number" min={1} step={1} value={noMin ? '' : minAmount} disabled={disabled || noMin} style={{ width: 120 }}
                  onChange={(e) => { setMinAmount(e.target.value); setSettingsMsg(null) }} data-testid="vouchers-min" />
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
                <input type="checkbox" checked={noMin} disabled={disabled} onChange={(e) => { setNoMin(e.target.checked); setSettingsMsg(null) }} data-testid="vouchers-no-min" />
                {t('noMinimum')}
              </label>
            </div>
            <label style={field}>{t('presets', { currency })}
              <input className="input" inputMode="decimal" value={presets} disabled={disabled} placeholder="100, 250, 500" style={{ width: 180 }}
                onChange={(e) => { setPresets(e.target.value); setSettingsMsg(null) }} data-testid="vouchers-presets" />
            </label>
            <label style={field}>{t('months')}
              <input className="input" type="number" min={1} max={60} value={months} disabled={disabled} style={{ width: 120 }}
                onChange={(e) => { setMonths(e.target.value); setSettingsMsg(null) }} data-testid="vouchers-months" />
            </label>
            <label style={field}>{t('vatMode')}
              <select className="input" value={vatMode} disabled={disabled} onChange={(e) => { setVatMode(e.target.value === 'single' ? 'single' : 'multi'); setSettingsMsg(null) }}
                data-testid="vouchers-vat">
                <option value="multi">{t('vat.multi')}</option>
                <option value="single">{t('vat.single')}</option>
              </select>
            </label>
          </div>
          <p className="helper-text" style={{ margin: 0 }}>{t('vatHelp')}</p>
          <label style={field}>{t('terms')}
            <textarea className="input" rows={4} maxLength={2000} value={terms} disabled={disabled}
              onChange={(e) => { setTerms(e.target.value); setSettingsMsg(null) }} placeholder={t('termsPlaceholder')} data-testid="vouchers-terms" />
          </label>
          <label style={field}>{t('termsLang')}
            <select className="input" value={termsLang} disabled={disabled} data-testid="vouchers-terms-lang"
              onChange={(e) => { setTermsLang(e.target.value as Locale); setSettingsMsg(null) }}>
              {locales.map((l) => <option key={l} value={l}>{localeNames[l]}</option>)}
            </select>
          </label>
          <p className="helper-text" style={{ margin: 0 }} data-testid="vouchers-terms-help">{t('termsTranslateHelp')}</p>
          {isAdmin && (
            <div><button type="button" className="btn btn-secondary" disabled={disabled} onClick={saveSettings} data-testid="vouchers-save">{t('save')}</button></div>
          )}
          {settingsMsg && <span role="status" data-testid="vouchers-settings-msg" data-ok={settingsMsg.ok ? 'true' : 'false'}
            style={{ fontSize: 14, color: settingsMsg.ok ? 'rgb(var(--success))' : 'rgb(var(--danger))' }}>{settingsMsg.text}</span>}
        </div>
      </section>

      <section data-testid="vouchers-list" style={{ border: '1px solid rgb(var(--border))', borderRadius: 'var(--radius)' }}>
        <div style={{ padding: 'var(--space-5) var(--space-6)', borderBottom: '1px solid rgb(var(--border))', ...row, justifyContent: 'space-between' }}>
          <h2 style={{ fontSize: 16, fontWeight: 600, color: 'rgb(var(--text))', margin: 0 }}>{t('listTitle')}</h2>
          {isAdmin && enabled && !draft && (
            <button type="button" className="btn btn-primary" disabled={busy} data-testid="voucher-new"
              onClick={() => { setMsg(null); setDraft({ amount: minAmount, buyerName: '', buyerEmail: '', buyerPhone: '', recipientName: '', message: '', delivery: 'email', postalAddress: '', locale: LOCALES.includes(lang) ? lang : 'en', note: '' }) }}>
              {t('new')}
            </button>
          )}
        </div>
        <div style={{ padding: 'var(--space-6)', display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
          {!enabled && <p style={muted} data-testid="vouchers-off">{t('offNote')}</p>}

          {draft && (
            <form data-testid="voucher-form" onSubmit={(e) => { e.preventDefault(); void create() }}
              style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', padding: 'var(--space-4)', background: 'rgb(var(--surface-2, var(--surface)))', borderRadius: 'var(--radius)', border: '1px solid rgb(var(--border))' }}>
              <div style={{ display: 'flex', gap: 'var(--space-4)', flexWrap: 'wrap' }}>
                <label style={field}>{noMin ? t('form.amountAny', { currency }) : t('form.amount', { currency, min: money(Number(minAmount) || 0) })}
                  <input className="input" inputMode="decimal" required value={draft.amount} style={{ width: 140 }}
                    onChange={(e) => setDraft({ ...draft, amount: e.target.value })} data-testid="voucher-amount" />
                </label>
                <label style={field}>{t('form.language')}
                  <select className="input" value={draft.locale} onChange={(e) => setDraft({ ...draft, locale: e.target.value })} data-testid="voucher-locale">
                    {LOCALES.map((l) => <option key={l} value={l}>{l.toUpperCase()}</option>)}
                  </select>
                </label>
              </div>
              <div style={{ display: 'flex', gap: 'var(--space-4)', flexWrap: 'wrap' }}>
                <label style={field}>{t('form.buyerName')}
                  <input className="input" required maxLength={200} value={draft.buyerName} onChange={(e) => setDraft({ ...draft, buyerName: e.target.value })} data-testid="voucher-buyer-name" />
                </label>
                <label style={field}>{t('form.buyerEmail')}
                  <input className="input" type="email" maxLength={254} required={draft.delivery === 'email'} value={draft.buyerEmail}
                    onChange={(e) => setDraft({ ...draft, buyerEmail: e.target.value })} data-testid="voucher-buyer-email" />
                </label>
                <label style={field}>{t('form.buyerPhone')}
                  <input className="input" type="tel" maxLength={40} value={draft.buyerPhone} onChange={(e) => setDraft({ ...draft, buyerPhone: e.target.value })} data-testid="voucher-buyer-phone" />
                </label>
              </div>
              <div style={{ display: 'flex', gap: 'var(--space-4)', flexWrap: 'wrap' }}>
                <label style={field}>{t('form.recipient')}
                  <input className="input" maxLength={200} value={draft.recipientName} onChange={(e) => setDraft({ ...draft, recipientName: e.target.value })} data-testid="voucher-recipient" />
                </label>
                <label style={{ ...field, flex: '1 1 260px' }}>{t('form.message')}
                  <input className="input" maxLength={500} value={draft.message} onChange={(e) => setDraft({ ...draft, message: e.target.value })} data-testid="voucher-message" />
                </label>
              </div>
              <fieldset style={{ border: 0, padding: 0, margin: 0, ...row }}>
                <legend style={{ fontSize: 14, marginBottom: 4 }}>{t('form.delivery')}</legend>
                {(['email', 'post'] as const).map((d) => (
                  <label key={d} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 14, marginRight: 'var(--space-4)' }}>
                    <input type="radio" name="voucher-delivery" checked={draft.delivery === d} onChange={() => setDraft({ ...draft, delivery: d })} data-testid={`voucher-delivery-${d}`} />
                    {t(`delivery.${d}`)}
                  </label>
                ))}
              </fieldset>
              {draft.delivery === 'post' && (
                <label style={field}>{t('form.address')}
                  <textarea className="input" rows={3} required maxLength={500} value={draft.postalAddress}
                    onChange={(e) => setDraft({ ...draft, postalAddress: e.target.value })} data-testid="voucher-address" />
                </label>
              )}
              <label style={field}>{t('form.note')}
                <input className="input" maxLength={500} value={draft.note} onChange={(e) => setDraft({ ...draft, note: e.target.value })} data-testid="voucher-note" />
              </label>
              <p style={muted}>{t('form.help')}</p>
              <div style={row}>
                <button type="submit" className="btn btn-primary" disabled={busy} data-testid="voucher-create" {...hint(tHint('voucherCreate'))}>{t('form.create')}</button>
                <button type="button" className="btn" disabled={busy} onClick={() => setDraft(null)}>{t('form.cancel')}</button>
              </div>
            </form>
          )}

          {list.length > 5 && (
            <input className="input" type="search" placeholder={t('search')} value={search} onChange={(e) => setSearch(e.target.value)} data-testid="vouchers-search" />
          )}
          {loaded && !list.length && <p style={muted} data-testid="vouchers-empty">{t('empty')}</p>}

          {shown.map((v) => {
            const balance = Math.round((v.amount - (used[v.id] ?? 0)) * 100) / 100
            const state: VoucherState = voucherState({ status: v.status, balance, expiresAt: v.expires_at, today })
            return (
              <div key={v.id} data-testid="voucher-row" data-number={v.number} data-code={v.code} data-state={state}
                style={{ borderTop: '1px solid rgb(var(--border))', paddingTop: 'var(--space-3)', display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
                <div style={{ ...row, justifyContent: 'space-between' }}>
                  <span><strong>{v.number}</strong> · <code data-testid="voucher-code">{v.code}</code> · {t(`state.${state}`)}{v.source === 'widget' ? ` · ${t('online')}` : ''}
                    {expiresSoon(state, v.expires_at, today) && (
                      <span data-testid="voucher-expires-soon" style={{ marginLeft: 6, fontSize: 12, padding: '1px 6px', borderRadius: 999, background: 'rgb(var(--warning) / 0.15)', color: 'rgb(var(--warning))' }}>{t('expiresSoon')}</span>
                    )}</span>
                  <span>{money(v.amount, v.currency)}{balance !== v.amount && state !== 'cancelled' ? ` · ${t('left', { amount: money(Math.max(0, balance), v.currency) })}` : ''}</span>
                </div>
                <p style={muted}>
                  {v.recipient_name ? t('forFrom', { to: v.recipient_name, from: v.buyer_name }) : v.buyer_name}
                  {` · ${t(`delivery.${v.delivery}`)}`}
                  {v.expires_at ? ` · ${t('expires', { date: v.expires_at })}` : ''}
                  {v.delivery === 'email' && v.emailed_at && v.status === 'active' ? ` · ${t('emailed')}` : ''}
                  {v.delivery === 'post' && v.sent_at ? ` · ${t('posted')}` : ''}
                  {v.invoice_status === 'to_send' ? ` · ${t('invoiceToSend')}` : ''}
                  {v.invoice_status === 'sent' ? ` · ${t('invoiceSent')}` : ''}
                </p>
                {v.delivery === 'post' && v.status === 'active' && !v.sent_at && v.postal_address && (
                  <p style={{ ...muted, whiteSpace: 'pre-line' }}>{v.postal_address}</p>
                )}
                {isAdmin && (
                  payFor === v.id ? (
                    <form style={{ ...row, alignItems: 'flex-end' }} onSubmit={(e) => { e.preventDefault(); void act(v, 'paid', { method: payMethod }).then((ok) => { if (ok) setPayFor(null) }) }}>
                      <label style={field}>{t('payMethod')}
                        <select className="input" value={payMethod} onChange={(e) => setPayMethod(e.target.value)} data-testid="voucher-pay-method">
                          <option value="transfer">{t('method.transfer')}</option>
                          <option value="cash">{t('method.cash')}</option>
                          <option value="card">{t('method.card')}</option>
                        </select>
                      </label>
                      <button type="submit" className="btn btn-primary" disabled={busy} data-testid="voucher-pay-confirm" {...hint(tHint('voucherPaid'))}>{t('confirmPaid')}</button>
                      <button type="button" className="btn" onClick={() => setPayFor(null)}>{t('form.cancel')}</button>
                    </form>
                  ) : (
                    <div style={row}>
                      {v.status === 'pending_payment' && (
                        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => { setPayFor(v.id); setPayMethod('transfer') }}
                          data-testid="voucher-mark-paid" {...hint(tHint('stVoucherMarkPaid'))}>{t('markPaid')}</button>
                      )}
                      {v.status === 'active' && (
                        <a className="btn" href={`/api/staff/vouchers/${v.id}/pdf`} target="_blank" rel="noopener noreferrer" data-testid="voucher-pdf" {...hint(tHint('stVoucherPdf'))}>{t('pdf')}</a>
                      )}
                      {v.status !== 'cancelled' && v.buyer_email && (
                        <button type="button" className="btn" disabled={busy} onClick={() => void act(v, 'resend')} data-testid="voucher-resend" {...hint(tHint('voucherResend'))}>
                          {v.status === 'active' ? t('resendVoucher') : t('resendPayment')}
                        </button>
                      )}
                      {v.status === 'active' && v.delivery === 'post' && !v.sent_at && (
                        <button type="button" className="btn" disabled={busy} onClick={() => void act(v, 'sent')} data-testid="voucher-mark-posted" {...hint(tHint('voucherPosted'))}>{t('markPosted')}</button>
                      )}
                      {v.invoice_status === 'to_send' && (
                        <button type="button" className="btn" disabled={busy} onClick={() => void act(v, 'invoice_sent')} data-testid="voucher-invoice-sent" {...hint(tHint('voucherInvoiceSent'))}>{t('markInvoiceSent')}</button>
                      )}
                      {v.status !== 'cancelled' && !(used[v.id] > 0) && (
                        <button type="button" className="btn" disabled={busy} data-testid="voucher-cancel" {...hint(tHint('voucherCancel'))}
                          onClick={async () => { if (await askConfirm(t('cancelConfirm', { number: v.number }), { danger: true })) void act(v, 'cancel') }}>{t('cancel')}</button>
                      )}
                    </div>
                  )
                )}
              </div>
            )
          })}

          {msg && <p role={msg.ok ? 'status' : 'alert'} data-testid="vouchers-msg" style={{ ...muted, color: msg.ok ? 'rgb(var(--success))' : 'rgb(var(--danger))' }}>{msg.text}</p>}
        </div>
      </section>
    </>
  )
}
