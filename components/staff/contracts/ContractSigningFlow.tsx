'use client'

import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslations } from 'next-intl'
import ContractText from './ContractText'
import SignaturePad from './SignaturePad'
import { guestText } from '@/lib/contracts/tabletText'
import { tokenize, type AskQuestion } from '@/lib/contracts/template'
import type { ContractValues } from '@/lib/contracts/fields'
import { prepareScan } from '@/lib/contracts/scanImage'
import { createClient } from '@/lib/supabase/client'
import { hint } from '@/lib/ui/hint'

// Digital contracts, tablet signing (PR C2): the full-screen signing flow at handover.
//   1. staff check the values (prices, questions, any field)   2. ID check (type + last 4 characters)
//   3. the renter reads the contract (text, or the exact PDF)  4. renter consent, name, signature
//   5. staff name and signature → /sign
// Step 3 fetches the PDF to be signed and its SHA-256 from /document; /sign re-creates it from the
// same values and refuses if it differs, so the renter signs exactly what was shown.
// Paper signing (PR C3, migration 118, `paper`): 1. check the values  2. print the same PDF (empty
// signature lines; /print saves the values and logs the PDF's hash)  3. after both sign by hand,
// photograph the signed pages: they go straight to private storage, then /paper records the
// signing. `startAt="upload"` resumes at step 3 for a contract printed earlier.

interface Loaded {
  contractId: string
  companyId: string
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
const PAPER_STEPS = ['check', 'print', 'upload'] as const
type Step = (typeof STEPS)[number] | (typeof PAPER_STEPS)[number] | 'done'
const MAX_PAGES = 10
const ID_TYPES = ['id_card', 'passport', 'driving_licence', 'other'] as const

const lbl: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 4, fontSize: 14 }
const muted: React.CSSProperties = { color: 'rgb(var(--muted))', fontSize: 14, margin: 0 }

export default function ContractSigningFlow({ bookingId, locale, onClose, paper = false, startAt }: {
  bookingId: string
  locale?: string | null
  onClose: (changed: boolean) => void
  paper?: boolean
  startAt?: 'upload'
}) {
  const t = useTranslations('contractSigning')
  const th = useTranslations('hints')
  const steps: readonly Step[] = paper ? PAPER_STEPS : STEPS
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
  const [printed, setPrinted] = useState<{ sha: string; url: string } | null>(null)
  const [files, setFiles] = useState<File[]>([])

  const errorText = (code: string | undefined) => {
    if (paper && code === 'document_changed') return t('errors.paper_changed')
    const known = ['document_changed', 'paper_mode', 'not_draft', 'no_template', 'disabled', 'cancelled', 'not_printed', 'file_missing'] as const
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
        if (startAt === 'upload') setStep('upload')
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
  useEffect(() => () => { if (printed) URL.revokeObjectURL(printed.url) }, [printed])

  const g = guestText(data?.locale ?? 'en')
  const consentText = data ? g.consent({ title: data.title, version: data.version, booking: String(values['booking.number'] ?? '') }) : ''
  const setValue = (k: string, v: string | boolean) => { setValues((x) => ({ ...x, [k]: v })); setPresign(null); setPrinted(null) }

  /** Paper: saves the values and gets the PDF to print (same as the tablet's, empty signature lines). */
  async function printDocument(): Promise<boolean> {
    if (!data) return false
    setBusy(true)
    setError('')
    try {
      const res = await fetch(`/api/staff/contracts/${data.contractId}/print`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ values }),
      })
      if (!res.ok) { setError(errorText((await res.json().catch(() => ({}))).error)); return false }
      const sha = res.headers.get('X-Document-Sha256') ?? ''
      setPrinted({ sha, url: URL.createObjectURL(await res.blob()) })
      return true
    } catch {
      setError(t('errors.generic'))
      return false
    } finally {
      setBusy(false)
    }
  }

  /** Paper: uploads the photographed signed pages to private storage, then records the signing. */
  async function signPaper() {
    if (!data) return
    if (!guestName.trim() || !staffName.trim()) { setError(t('errors.name')); return }
    if (files.length === 0) { setError(t('errors.files')); return }
    setBusy(true)
    try {
      const bucket = createClient().storage.from('booking-documents')
      const prefix = `${data.companyId}/${bookingId}/contracts/${data.contractId}/`
      const stamp = Date.now()
      const scanPaths: string[] = []
      for (const [i, f] of files.entries()) {
        const scan = await prepareScan(f)
        if (!scan) { setError(t('errors.file_type', { name: f.name })); return }
        const path = `${prefix}paper-page-${stamp}-${i + 1}.${scan.ext}`
        const up = await bucket.upload(path, scan.blob, { contentType: scan.type, upsert: false })
        if (up.error) { setError(t('errors.upload_failed')); return }
        scanPaths.push(path)
      }
      const res = await fetch(`/api/staff/contracts/${data.contractId}/paper`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ guestName: guestName.trim(), staffName: staffName.trim(), scanPaths }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) { setError(errorText(body.error)); return }
      setEmailed({ ok: body.emailed === true, to: String(body.to ?? '') })
      setStep('done')
    } catch {
      setError(t('errors.generic'))
    } finally {
      setBusy(false)
    }
  }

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
    if (paper) {
      if (step === 'check') { if (printed || (await printDocument())) setStep('print') }
      else if (step === 'print') setStep('upload')
      else if (step === 'upload') await signPaper()
      return
    }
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
    const i = steps.indexOf(step)
    if (i > 0) setStep(steps[i - 1])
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

  const stepNo = steps.indexOf(step) + 1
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
          {step !== 'done' && <span style={muted}>{t('stepOf', { n: stepNo, total: steps.length })}</span>}
        </div>

        {!data && !error && <p style={muted}>{t('loading')}</p>}

        {data && step === 'check' && (<>
          <p style={muted}>{paper ? t('check.paperHelp') : t('check.help')}</p>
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
            <button type="button" className="btn btn-secondary" data-testid="contract-show-all" {...hint(th('bkContractShowAll'))} onClick={() => setShowAll((s) => !s)}>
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

        {data && step === 'print' && (<>
          <p style={muted}>{t('paper.printHelp')}</p>
          <div style={{ display: 'flex', gap: 'var(--space-3)', flexWrap: 'wrap' }}>
            {printed ? (
              <a className="btn btn-primary" href={printed.url} target="_blank" rel="noopener" data-testid="contract-print-open">{t('paper.openPrint')}</a>
            ) : (
              <button type="button" className="btn btn-primary" data-testid="contract-print-again" disabled={busy} onClick={() => void printDocument()}>{t('paper.print')}</button>
            )}
          </div>
          <div className="surface" style={{ padding: 'var(--space-4)' }}>
            <ContractText body={data.body} values={values} />
          </div>
        </>)}

        {data && step === 'upload' && (<>
          <p style={muted}>{t('paper.uploadHelp')}</p>
          <label style={lbl}>
            {t('paper.renterName')}
            <input className="input" data-testid="contract-guest-name" value={guestName} maxLength={200} onChange={(e) => setGuestName(e.target.value)} />
          </label>
          <label style={lbl}>
            {t('staff.name')}
            <input className="input" data-testid="contract-staff-name" value={staffName} maxLength={200} onChange={(e) => setStaffName(e.target.value)} />
          </label>
          <label style={lbl}>
            {t('paper.pages')}
            <input type="file" className="input" data-testid="contract-paper-files" multiple accept="image/*,application/pdf" disabled={busy}
              onChange={(e) => { setFiles(Array.from(e.target.files ?? []).slice(0, MAX_PAGES)); setError('') }} />
            <span style={{ ...muted, fontSize: 13 }} data-testid="contract-paper-count">
              {files.length ? t('paper.chosen', { count: files.length }) : t('paper.pagesHelp', { max: MAX_PAGES })}
            </span>
          </label>
        </>)}

        {step === 'done' && (
          <p data-testid="contract-signed" data-emailed={emailed?.ok ? 'true' : 'false'} style={{ margin: 0, fontSize: 15 }}>
            {emailed?.ok ? t('done.emailed', { email: emailed.to }) : paper ? t('done.paperNotEmailed') : t('done.notEmailed')}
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
                {step === 'staff' || step === 'upload' ? (busy ? t('signing') : step === 'upload' ? t('paper.finish') : t('finish')) : busy ? t('loading') : t('next')}
              </button>
            )}
          </>)}
        </div>
      </div>
    </div>,
    document.body,
  )
}
