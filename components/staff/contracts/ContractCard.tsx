'use client'

import { useCallback, useEffect, useState } from 'react'
import { useTranslations } from 'next-intl'
import { useCompanyAddon } from '@/components/staff/useCompanyAddon'
import ContractSigningFlow from './ContractSigningFlow'
import DriverEligibilityPanel from '@/components/staff/DriverEligibilityPanel'

// Digital contracts, tablet signing (PR C2): the booking's rental contract at handover and on the
// booking page. Shows whether it is signed, starts the tablet signing, and opens the signed PDF.
// Companies that sign on paper (per renter type, Setup → Terms) see a note instead (PR C3 adds
// recording the paper signing).
// Driver eligibility (113): the drivers' check sits on top; a failed driver without a manager's
// override blocks signing (and, through onDriversBlocked, the handover).

interface Status {
  status: 'none' | 'draft' | 'signed'
  mode: 'tablet' | 'paper'
  variant: 'individual' | 'company'
  locales: string[]
  signedAt: string | null
  pdfUrl: string | null
}

const LOCALE_NAMES: Record<string, string> = { sk: 'Slovenčina', cs: 'Čeština', en: 'English', de: 'Deutsch', pl: 'Polski' }

export default function ContractCard({ bookingId, onDriversBlocked }: { bookingId: string; onDriversBlocked?: (blocked: boolean) => void }) {
  const t = useTranslations('contractSigning')
  const enabled = useCompanyAddon('digital_contracts')
  const [s, setS] = useState<Status | null>(null)
  const [failed, setFailed] = useState(false)
  const [open, setOpen] = useState(false)
  const [locale, setLocale] = useState<string>('')
  const [driversBlocked, setDriversBlocked] = useState(false)

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/staff/bookings/${bookingId}/contract`, { cache: 'no-store' })
      if (!res.ok) { setFailed(true); return }
      setS((await res.json()) as Status)
      setFailed(false)
    } catch {
      setFailed(true)
    }
  }, [bookingId])

  useEffect(() => {
    if (enabled) Promise.resolve().then(load)
  }, [enabled, load])

  const onBlocked = useCallback((b: boolean) => { setDriversBlocked(b); onDriversBlocked?.(b) }, [onDriversBlocked])

  if (!enabled) return null

  const fmt = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
  const statusText = !s ? (failed ? t('errors.generic') : t('loading'))
    : s.status === 'signed' ? t('card.signed', { at: s.signedAt ? fmt(s.signedAt) : '' })
    : s.status === 'draft' ? t('card.draft')
    : t('card.none')

  return (
    <div className="surface" data-testid="contract-card" data-status={s?.status ?? 'loading'} data-mode={s?.mode ?? ''}
      style={{ padding: 'var(--space-4)', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--space-3)', flexWrap: 'wrap', alignItems: 'baseline' }}>
        <strong>{t('card.title')}</strong>
        <span data-testid="contract-card-status" style={{ fontSize: 13, color: s?.status === 'signed' ? 'rgb(var(--success))' : 'rgb(var(--muted))' }}>
          {statusText}
        </span>
      </div>

      {s && s.status !== 'signed' && <DriverEligibilityPanel bookingId={bookingId} onBlockedChange={onBlocked} />}

      {s && s.status === 'signed' && s.pdfUrl && (
        <div>
          <a className="btn btn-secondary" href={s.pdfUrl} target="_blank" rel="noopener" data-testid="contract-card-pdf">{t('card.openPdf')}</a>
        </div>
      )}

      {s && s.status !== 'signed' && s.locales.length === 0 && (
        <p data-testid="contract-card-no-template" style={{ margin: 0, fontSize: 14, color: 'rgb(var(--muted))' }}>{t('card.noTemplate')}</p>
      )}

      {s && s.status !== 'signed' && s.locales.length > 0 && s.mode === 'paper' && (
        <p data-testid="contract-card-paper" style={{ margin: 0, fontSize: 14, color: 'rgb(var(--muted))' }}>{t('card.paper')}</p>
      )}

      {s && s.status !== 'signed' && s.locales.length > 0 && s.mode === 'tablet' && (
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
          <button type="button" className="btn btn-primary" data-testid="contract-card-sign" disabled={driversBlocked} onClick={() => setOpen(true)}>
            {s.status === 'draft' ? t('card.continue') : t('card.sign')}
          </button>
        </div>
      )}

      {open && (
        <ContractSigningFlow bookingId={bookingId} locale={locale || null}
          onClose={() => { setOpen(false); void load() }} />
      )}
    </div>
  )
}
