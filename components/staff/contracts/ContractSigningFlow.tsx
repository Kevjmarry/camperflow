'use client'

import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslations } from 'next-intl'
import ContractText from './ContractText'
import SignaturePad from './SignaturePad'
import { guestText } from '@/lib/contracts/tabletText'
import { tokenize, type AskQuestion } from '@/lib/contracts/template'
import type { ContractValues } from '@/lib/contracts/fields'

// Digital contracts, tablet signing (PR C2): the full-screen signing flow at handover.
//   1. staff check the values (prices, questions, any field)   2. ID check (type + last 4 characters)
//   3. the renter reads the contract (text, or the exact PDF)  4. renter consent, name, signature
//   5. staff name and signature → /sign
// Step 3 fetches the PDF to be signed and its SHA-256 from /document; /sign re-creates it from the
// same values and refuses if it differs, so the renter signs exactly what was shown.

interface Loaded {
  contractId: string
  locale: string
  title: string
  version: number
  body: string
  questions: AskQuestion[]
  values: ContractValues
  renterName: string
  renterEmail: string
  staffName: string
}

const STEPS = ['check', 'id', 'read', 'guest', 'staff'] as const
type Step = (typeof STEPS)[number] | 'done'
const ID_TYPES = ['id_card', 'passport', 'driving_licence', 'other'] as const

const lbl: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 4, fontSize: 14 }
const muted: React.CSSProperties = { color: 'rgb(var(--muted))', fontSize: 14, margin: 0 }

export default function ContractSigningFlow({ bookingId, locale, onClose }: {
  bookingId: string
  locale?: string | null
  onClose: (changed: boolean) => void
}) {
  const t = useTranslations('contractSigning')
  const [data, setData] = useState<Loaded | null>(null)
  const [values, setValues] = useState<ContractValues>({})
  const [step, setStep] = useState<Step>('check')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [showAll, setShowAll] = useState(false)
  const [idType, setIdType] = useState<string>('')
  const [idLast4, setIdLast4] = useState('')
  const [presign, setPresign] = useState<{ sha: string; url: string } | null>(null)
  const [consent, setConsent] = useState(false)
  const [guestName, setGuestName] = useState('')
  const [guestSig, setGuestSig] = useState<string | null>(null)
  const [staffName, setStaffName] = useState('')
  const [staffSig, setStaffSig] = useState<string | null>(null)
  const [emailed, setEmailed] = useState<{ ok: boolean; to: string } | null>(null)

  const errorText = (code: string | undefined) => {
    const known = ['document_changed', 'paper_mode', 'not_draft', 'no_template', 'disabled', 'cancelled'] as const
    return known.includes(code as (typeof known)[number]) ? t(`errors.${code as (typeof known)[number]}`) : t('errors.generic')
  }

  useEffect(() => {
    let live = true
    fetch(`/api/staff/bookings/${bookingId}/contract`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(locale ? { locale } : {}),
    })
      .then(async (res) => {
        const body = await res.json().catch(() => ({}))
        if (!live) return
        if (!res.ok) { setError(errorText(body.error)); return }
        const d = body as Loaded
        // The answers start at the template's defaults (yes/no questions at "no"), so the renter
        // sees and signs the same thing that ends up in the PDF.
        const v: ContractValues = { ...d.values }
        for (const q of d.questions) {
          const key = `ask.${q.name}`
          if (v[key] === undefined) v[key] = q.type === 'box' ? false : q.def ?? ''
        }
        setData(d)
        setValues(v)
        setGuestName(d.renterName)
        setStaffName(d.staffName)
      })
      .catch(() => live && setError(t('errors.generic')))
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookingId, locale])

  // Keys the template uses, in order: prices first, then everything else.
  const used = useMemo(() => {
    if (!data) return { prices: [] as string[], other: [] as string[] }
    const keys: string[] = []
    for (const tok of tokenize(data.body)) {
      if ((tok.kind === 'field' || tok.kind === 'box') && !keys.includes(tok.key) && !tok.key.startsWith('ask.') && tok.key !== 'extras.table' && tok.key !== 'equipment.table') keys.push(tok.key)
    }
    const isPrice = (k: string) => k.startsWith('price.') || /^extra\.[^.]+\.price$/.test(k)
    return { prices: keys.filter(isPrice), other: keys.filter((k) => !isPrice(k)) }
  }, [data])

  useEffect(() => () => { if (presign) URL.revokeObjectURL(presign.url) }, [presign])

  const g = guestText(data?.locale ?? 'en')
  const consentText = data ? g.consent({ title: data.title, version: data.version, booking: String(values['booking.number'] ?? '') }) : ''
  const setValue = (k: string, v: string | boolean) => { setValues((x) => ({ ...x, [k]: v })); setPresign(null) }

  async function loadDocument(): Promise<boolean> {
    if (!data) return false
    setBusy(true)
    setError('')
    try {
      const res = await fetch(`/api/staff/contracts/${data.contractId}/document`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ values }),
      })
      if (!res.ok) { setError(errorText((await res.json().catch(() => ({}))).error)); return false }
      const sha = res.headers.get('X-Document-Sha256') ?? ''
      const url = URL.createObjectURL(await res.blob())
      setPresign({ sha, url })
      return true
    } catch {
      setError(t('errors.generic'))
      return false
    } finally {
      setBusy(false)
    }
  }

  async function next() {
    setError('')
    if (step === 'check') setStep('id')
    else if (step === 'id') {
      if (!idType || !/^[A-Za-z0-9]{1,4}$/.test(idLast4)) { setError(t('errors.id')); return }
      if (presign || (await loadDocument())) setStep('read')
    } else if (step === 'read') setStep('guest')
    else if (step === 'guest') {
      if (!consent) { setError(t('errors.consent')); return }
      if (!guestName.trim()) { setError(t('errors.name')); return }
      if (!guestSig) { setError(t('errors.signature')); return }
      setStep('staff')
    } else if (step === 'staff') await sign()
  }

  function back() {
    setError('')
    const i = STEPS.indexOf(step as (typeof STEPS)[number])
    if (i > 0) setStep(STEPS[i - 1])
  }

  async function sign() {
    if (!data || !presign) return
    if (!staffName.trim()) { setError(t('errors.name')); return }
    if (!staffSig) { setError(t('errors.signature')); return }
    setBusy(true)
    try {
      const res = await fetch(`/api/staff/contracts/${data.contractId}/sign`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          values, guestName: guestName.trim(), staffName: staffName.trim(), guestSignature: guestSig, staffSignature: staffSig,
          consentText, presignSha256: presign.sha, idDocumentType: idType, idDocumentLast4: idLast4.toUpperCase(),
        }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(errorText(body.error))
        if (body.error === 'document_changed') { setPresign(null); setStep('read'); void loadDocument() }
        return
      }
      setEmailed({ ok: body.emailed === true, to: String(values['renter.email'] || data.renterEmail || '') })
      setStep('done')
    } catch {
      setError(t('errors.generic'))
    } finally {
      setBusy(false)
    }
  }

  const stepNo = STEPS.indexOf(step as (typeof STEPS)[number]) + 1
  const field = (k: string) => {
    const v = values[k]
    if (typeof v === 'boolean') {
      return (
        <label key={k} style={{ ...lbl, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <input type="checkbox" checked={v} data-testid={`contract-value-${k}`} onChange={(e) => setValue(k, e.target.checked)} />
          <code>{k}</code>
        </label>
      )
    }
    return (
      <label key={k} style={lbl}>
        <code>{k}</code>
        <input className="input" data-testid={`contract-value-${k}`} value={v ?? ''} maxLength={2000} onChange={(e) => setValue(k, e.target.value)} />
      </label>
    )
  }

  // Rendered on <body>, above everything (incl. the iOS "install app" bar), so nothing covers the
  // signing buttons.
  return createPortal(
    <div role="dialog" aria-modal="true" data-testid="contract-signing" data-step={step}
      style={{ position: 'fixed', inset: 0, zIndex: 10000, background: 'rgb(var(--app-bg))', overflowY: 'auto' }}>
      <div style={{ maxWidth: 820, margin: '0 auto', padding: 'var(--space-5)', display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 'var(--space-3)' }}>
          <strong style={{ fontSize: 18 }}>
            {step === 'done' ? t('done.title') : step === 'read' || step === 'guest' ? (step === 'read' ? g.readTitle : g.signTitle) : t(`steps.${step}`)}
          </strong>
          {step !== 'done' && <span style={muted}>{t('stepOf', { n: stepNo, total: STEPS.length })}</span>}
        </div>

        {!data && !error && <p style={muted}>{t('loading')}</p>}

        {data && step === 'check' && (<>
          <p style={muted}>{t('check.help')}</p>
          {data.questions.length > 0 && (
            <section style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }} data-testid="contract-questions">
              <strong>{t('check.questions')}</strong>
              {data.questions.map((q) => field(`ask.${q.name}`))}
            </section>
          )}
          {used.prices.length > 0 && (
            <section style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }} data-testid="contract-prices">
              <strong>{t('check.prices')}</strong>
              {used.prices.map(field)}
            </section>
          )}
          <div>
            <button type="button" className="btn btn-secondary" data-testid="contract-show-all" onClick={() => setShowAll((s) => !s)}>
              {showAll ? t('check.hideAll') : t('check.showAll')}
            </button>
          </div>
          {showAll && <section style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>{used.other.map(field)}</section>}
        </>)}

        {data && step === 'id' && (<>
          <p style={muted}>{t('id.help')}</p>
          <label style={lbl}>
            {t('id.type')}
            <select className="input" data-testid="contract-id-type" value={idType} onChange={(e) => setIdType(e.target.value)}>
              <option value="">—</option>
              {ID_TYPES.map((x) => <option key={x} value={x}>{t(`id.types.${x}`)}</option>)}
            </select>
          </label>
          <label style={lbl}>
            {t('id.last4')}
            <input className="input" data-testid="contract-id-last4" value={idLast4} maxLength={4} autoComplete="off"
              onChange={(e) => setIdLast4(e.target.value.replace(/[^A-Za-z0-9]/g, '').toUpperCase())} />
            <span style={{ ...muted, fontSize: 13 }}>{t('id.last4Help')}</span>
          </label>
        </>)}

        {data && step === 'read' && (<>
          <p style={muted}>{g.readHelp}</p>
          {presign && (
            <div>
              <a className="btn btn-secondary" href={presign.url} target="_blank" rel="noopener" data-testid="contract-open-pdf">{g.openPdf}</a>
            </div>
          )}
          <div className="surface" style={{ padding: 'var(--space-4)' }}>
            <ContractText body={data.body} values={values} />
          </div>
        </>)}

        {data && step === 'guest' && (<>
          <label style={{ display: 'flex', gap: 10, alignItems: 'flex-start', fontSize: 15 }}>
            <input type="checkbox" checked={consent} data-testid="contract-consent" onChange={(e) => setConsent(e.target.checked)}
              style={{ marginTop: 4, width: 22, height: 22, flex: '0 0 auto' }} />
            <span data-testid="contract-consent-text">{consentText}</span>
          </label>
          <label style={lbl}>
            {g.name}
            <input className="input" data-testid="contract-guest-name" value={guestName} maxLength={200} onChange={(e) => setGuestName(e.target.value)} />
          </label>
          <SignaturePad label={g.signHere} clearLabel={g.clear} onChange={setGuestSig} testId="contract-guest-signature" />
          {guestSig && <p style={muted}>{g.handBack}</p>}
        </>)}

        {data && step === 'staff' && (<>
          <p style={muted}>{t('staff.help')}</p>
          <label style={lbl}>
            {t('staff.name')}
            <input className="input" data-testid="contract-staff-name" value={staffName} maxLength={200} onChange={(e) => setStaffName(e.target.value)} />
          </label>
          <SignaturePad label={t('staff.signHere')} clearLabel={t('staff.clear')} onChange={setStaffSig} testId="contract-staff-signature" disabled={busy} />
        </>)}

        {step === 'done' && (
          <p data-testid="contract-signed" data-emailed={emailed?.ok ? 'true' : 'false'} style={{ margin: 0, fontSize: 15 }}>
            {emailed?.ok ? t('done.emailed', { email: emailed.to }) : t('done.notEmailed')}
          </p>
        )}

        {error && <p role="alert" data-testid="contract-signing-error" style={{ color: 'rgb(var(--danger))', margin: 0 }}>{error}</p>}

        <div style={{ display: 'flex', gap: 'var(--space-3)', flexWrap: 'wrap', justifyContent: 'space-between', paddingBottom: 'var(--space-5)' }}>
          {step === 'done' ? (
            <button type="button" className="btn btn-primary" data-testid="contract-signing-close" onClick={() => onClose(true)}>{t('close')}</button>
          ) : (<>
            <div style={{ display: 'flex', gap: 'var(--space-3)' }}>
              <button type="button" className="btn btn-secondary" data-testid="contract-signing-cancel" disabled={busy} onClick={() => onClose(false)}>{t('cancel')}</button>
              {stepNo > 1 && <button type="button" className="btn btn-secondary" data-testid="contract-signing-back" disabled={busy} onClick={back}>{t('back')}</button>}
            </div>
            {data && (
              <button type="button" className="btn btn-primary" data-testid="contract-signing-next" disabled={busy} onClick={next}>
                {step === 'staff' ? (busy ? t('signing') : t('finish')) : busy ? t('loading') : t('next')}
              </button>
            )}
          </>)}
        </div>
      </div>
    </div>,
    document.body,
  )
}
