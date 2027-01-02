'use client'

import { useCallback, useEffect, useState } from 'react'
import { useTranslations } from 'next-intl'
import { useCompanyAddon } from '@/components/staff/useCompanyAddon'
import ContractSigningFlow from './ContractSigningFlow'
import DriverEligibilityPanel, { type DriverPanelPreload } from '@/components/staff/DriverEligibilityPanel'
import AddonLocked from '@/components/staff/billing/AddonLocked'
import { createClient } from '@/lib/supabase/client'
import { hint } from '@/lib/ui/hint'
import AskManager from '@/components/staff/AskManager'

// Digital contracts, tablet signing (PR C2): the booking's rental contract at handover and on the
// booking page. Shows whether it is signed, starts the tablet signing, and opens the signed PDF.
// Paper signing (PR C3, migration 118): the same contract printed, signed by hand, the signed pages
// photographed and uploaded. Companies that sign on paper (per renter type, Setup → Terms) get it as
// the main action; tablet companies can still print when the tablet can't be used.
// A signed contract (tablet or paper) can be opened, printed and e-mailed again; managers can void
// it with a reason, after which a new one can be signed.
// Driver eligibility (113): the drivers' check sits on top; a failed driver without a manager's
// override blocks signing (and, through onDriversBlocked, the handover).

interface Status {
  status: 'none' | 'draft' | 'signed'
  mode: 'tablet' | 'paper'
  variant: 'individual' | 'company'
  locales: string[]
  signedAt: string | null
  pdfUrl: string | null
  contractId: string | null
  method: 'tablet' | 'paper' | null
  scanUrls: string[]
  printed: boolean
  canManage: boolean
}

const LOCALE_NAMES: Record<string, string> = { sk: 'Slovenčina', cs: 'Čeština', en: 'English', de: 'Deutsch', pl: 'Polski' }

export default function ContractCard({ bookingId, onDriversBlocked, showLocked = false, driverPanel, closed = false, onStatus }: { bookingId: string; /** Handover checklist (PR 3, 2026-12-31): told the contract's status after each load, to tick "contract signed". */ onStatus?: (status: 'none' | 'draft' | 'signed') => void; /** The rental is finished or cancelled: nothing left to sign (demo audit 2026-12-28). */ closed?: boolean; onDriversBlocked?: (blocked: boolean) => void; /** Booking page: show what the add-on gives when it is off. */ showLocked?: boolean; /** Booking page: data the drivers' check reuses (Speed, Kevin 2026-12-25). */ driverPanel?: DriverPanelPreload }) {
  const t = useTranslations('contractSigning')
  const th = useTranslations('hints')
  const enabled = useCompanyAddon('digital_contracts')
  const [s, setS] = useState<Status | null>(null)
  const [failed, setFailed] = useState(false)
  const [open, setOpen] = useState<null | 'tablet' | 'paper' | 'upload'>(null)
  const [mail, setMail] = useState<{ ok: boolean; text: string } | null>(null)
  const [voiding, setVoiding] = useState(false)
  const [voidReason, setVoidReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [locale, setLocale] = useState<string>('')
  const [driversBlocked, setDriversBlocked] = useState(false)

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/staff/bookings/${bookingId}/contract`, { cache: 'no-store' })
      if (!res.ok) { setFailed(true); return }
      const next = (await res.json()) as Status
      setS(next)
      onStatus?.(next.status)
      setFailed(false)
    } catch {
      setFailed(true)
    }
  }, [bookingId, onStatus])

  useEffect(() => {
    if (enabled) Promise.resolve().then(load)
  }, [enabled, load])

  const onBlocked = useCallback((b: boolean) => { setDriversBlocked(b); onDriversBlocked?.(b) }, [onDriversBlocked])

  if (enabled === false && showLocked) return <AddonLocked addon="digital_contracts" feature="contracts" testId="contract-addon-locked" />
  if (!enabled) return null

  async function sendAgain() {
    if (!s?.contractId) return
    setBusy(true); setMail(null)
    try {
      const res = await fetch(`/api/staff/contracts/${s.contractId}/email`, { method: 'POST' })
      const body = await res.json().catch(() => ({}))
      setMail(res.ok && body.emailed ? { ok: true, text: t('card.emailed', { email: body.to }) }
        : { ok: false, text: body.error === 'no_email' ? t('card.noEmail') : t('card.emailFailed') })
    } catch {
      setMail({ ok: false, text: t('card.emailFailed') })
    } finally {
      setBusy(false)
    }
  }

  async function voidContract() {
    if (!s?.contractId || voidReason.trim().length < 3) return
    setBusy(true); setMail(null)
    const { data } = await createClient().rpc('void_contract', { p_contract_id: s.contractId, p_reason: voidReason.trim() })
    setBusy(false)
    if (!(data as { ok?: boolean } | null)?.ok) { setMail({ ok: false, text: t('errors.generic') }); return }
    setVoiding(false); setVoidReason('')
    await load()
  }

  const fmt = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
  const statusText = !s ? (failed ? t('errors.generic') : t('loading'))
    : s.status === 'signed' ? t(s.method === 'paper' ? 'card.signedPaper' : 'card.signed', { at: s.signedAt ? fmt(s.signedAt) : '' })
    : closed ? t('card.noneClosed')
    : s.status === 'draft' ? t('card.draft')
    : t('card.none')

  return (
    <div className="surface" data-testid="contract-card" data-status={s?.status ?? 'loading'} data-mode={s?.mode ?? ''} data-method={s?.method ?? ''}
      style={{ padding: 'var(--space-4)', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--space-3)', flexWrap: 'wrap', alignItems: 'baseline' }}>
        <strong>{t('card.title')}</strong>
        <span data-testid="contract-card-status" style={{ fontSize: 13, color: s?.status === 'signed' ? 'rgb(var(--success))' : 'rgb(var(--muted))' }}>
          {statusText}
        </span>
      </div>

      {s && s.status !== 'signed' && !closed && <DriverEligibilityPanel bookingId={bookingId} onBlockedChange={onBlocked} preload={driverPanel} />}

      {s && s.status === 'signed' && (
        <div style={{ display: 'flex', gap: 'var(--space-3)', flexWrap: 'wrap', alignItems: 'center' }}>
          {s.pdfUrl && <a className="btn btn-secondary" href={s.pdfUrl} target="_blank" rel="noopener" data-testid="contract-card-pdf">{t('card.openPdf')}</a>}
          {s.scanUrls.map((u, i) => (
            <a key={u} className="btn btn-secondary" href={u} target="_blank" rel="noopener" data-testid="contract-card-scan" {...hint(th('bkContractScan'))}>{t('card.signedPage', { n: i + 1 })}</a>
          ))}
          <button type="button" className="btn btn-secondary" data-testid="contract-card-email" {...hint(th('contractEmail'))} disabled={busy} onClick={sendAgain}>{t('card.sendAgain')}</button>
          {s.canManage && !voiding && (
            <button type="button" className="btn btn-secondary" data-testid="contract-card-void" {...hint(th('contractVoid'))} disabled={busy} onClick={() => { setVoiding(true); setMail(null) }}>{t('card.void')}</button>
          )}
        </div>
      )}
      {s && s.status === 'signed' && voiding && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
          <p style={{ margin: 0, fontSize: 14, color: 'rgb(var(--muted))' }}>{t('card.voidHelp')}</p>
          <input className="input" data-testid="contract-card-void-reason" value={voidReason} maxLength={500} placeholder={t('card.voidReason')}
            onChange={(e) => setVoidReason(e.target.value)} />
          <div style={{ display: 'flex', gap: 'var(--space-3)' }}>
            <button type="button" className="btn btn-primary" data-testid="contract-card-void-confirm" {...hint(th('contractVoid'))} disabled={busy || voidReason.trim().length < 3} onClick={voidContract}>{t('card.voidConfirm')}</button>
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => { setVoiding(false); setVoidReason('') }}>{t('cancel')}</button>
          </div>
        </div>
      )}
      {mail && <p data-testid="contract-card-msg" data-ok={mail.ok ? 'true' : 'false'} role="status"
        style={{ margin: 0, fontSize: 14, color: mail.ok ? 'rgb(var(--success))' : 'rgb(var(--danger))' }}>{mail.text}</p>}

      {s && s.status !== 'signed' && !closed && s.locales.length === 0 && (
        <p data-testid="contract-card-no-template" style={{ margin: 0, fontSize: 14, color: 'rgb(var(--muted))' }}>{t('card.noTemplate')}</p>
      )}

      {/* 249: only a manager can add a template or approve a driver, so staff can ask with one tap. */}
      {s && s.status !== 'signed' && !closed && !s.canManage && (s.locales.length === 0 || driversBlocked) && (
        <AskManager key={s.locales.length === 0 ? 'contract' : 'driver'} bookingId={bookingId} reason={s.locales.length === 0 ? 'contract' : 'driver'} />
      )}

      {s && s.status !== 'signed' && !closed && s.locales.length > 0 && s.mode === 'paper' && (
        <p data-testid="contract-card-paper" style={{ margin: 0, fontSize: 14, color: 'rgb(var(--muted))' }}>{t('card.paper')}</p>
      )}

      {s && s.status !== 'signed' && !closed && s.locales.length > 0 && (
        <div style={{ display: 'flex', gap: 'var(--space-3)', flexWrap: 'wrap', alignItems: 'flex-end' }}>
          {s.locales.length > 1 && (
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
              {t('card.language')}
              <select className="input" data-testid="contract-card-locale" value={locale} onChange={(e) => setLocale(e.target.value)}>
                <option value="">{t('card.languageAuto')}</option>
                {s.locales.map((l) => <option key={l} value={l}>{LOCALE_NAMES[l] ?? l}</option>)}
              </select>
            </label>
          )}
          {s.mode === 'tablet' && (
            <button type="button" className="btn btn-primary" data-testid="contract-card-sign" {...hint(th('contractSign'))} disabled={driversBlocked} onClick={() => setOpen('tablet')}>
              {s.status === 'draft' ? t('card.continue') : t('card.sign')}
            </button>
          )}
          <button type="button" className={s.mode === 'paper' ? 'btn btn-primary' : 'btn btn-secondary'} data-testid="contract-card-print" {...hint(th('contractPrint'))}
            disabled={driversBlocked} onClick={() => setOpen('paper')}>
            {s.mode === 'paper' ? t('card.print') : t('card.printFallback')}
          </button>
          {s.status === 'draft' && s.printed && (
            <button type="button" className="btn btn-secondary" data-testid="contract-card-upload" {...hint(th('contractUpload'))} disabled={driversBlocked} onClick={() => setOpen('upload')}>
              {t('card.upload')}
            </button>
          )}
        </div>
      )}

      {open && (
        <ContractSigningFlow bookingId={bookingId} locale={locale || null} paper={open !== 'tablet'} startAt={open === 'upload' ? 'upload' : undefined}
          onClose={() => { setOpen(null); void load() }} />
      )}
    </div>
  )
}
