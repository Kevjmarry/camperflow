'use client'

import { useState, useEffect, useRef } from 'react'
import Link from 'next/link'
import { useLocale, useTranslations } from 'next-intl'
import { hint } from '@/lib/ui/hint'

type DryRunResult = {
  dryRun: true
  snapshotCapturedAt: string
  needsConfirmation: boolean
  counts: Record<string, { current: number; snapshot: number }>
}

const SHORTCUTS = [
  { label: 'Pickup story',     id: 'ops-section-on-rent' },
  { label: 'Return story',     id: 'ops-section-next-up' },
  { label: 'Review story',     id: 'ops-section-reminders' },
  { label: 'Compliance story', id: 'ops-section-attention' },
] as const

// "What to try": one step per feature, each opening the demo record that shows it best
// (ids from lib/demo/alpine-snapshot.ts and lib/demo/story.ts; "Reset demo data" restores them).
const TOUR: { title: string; hint: string; href?: string; section?: string }[] = [
  { title: "Today's pickup: Lukas", hint: 'Online check-in done: renter form, 2 drivers, arrival time, extras.', href: '/staff/bookings/9a739596-ac2e-4be9-a613-375fef743743' },
  { title: 'Back today: Thomas', hint: 'Return check under way. Contract signed on the tablet at pickup; he reported a stiff awning crank, staff replied.', href: '/staff/bookings/1fd6155e-f621-4e73-a642-381a2d4da734' },
  { title: 'Young driver: Petra', hint: 'Her second driver is 21, allowed by a manager with a reason.', href: '/staff/bookings/38851cee-b898-4c02-8cac-8ceed50c0158' },
  { title: 'Requests inbox', hint: 'A new website request, a returning guest with 15% off, one confirmed.', href: '/staff/requests' },
  { title: 'What needs attention', hint: 'Expired insurance blocks the Laika; vignette due today; service by km.', section: 'ops-section-attention' },
  { title: 'Price list', hint: 'Seasons with minimum stays, VIP package, dogs only in the Laika.', href: '/staff/pricing' },
  { title: 'Client profile: Claudia', hint: 'Flagged do-not-contact: staff are warned on new bookings and requests.', href: '/staff/customers/d724eb98-eba3-4a5b-a29a-ef9a757f8b17' },
  { title: 'T&C and contracts', hint: 'Sample terms PDF and the contract template staff fill in at pickup.', href: '/staff/settings/terms' },
  { title: 'Paper contract: Matteo', hint: 'Printed, signed on paper and photographed; the signed PDF and the scan are kept.', href: '/staff/bookings/46d490f1-111d-4bc7-91b9-d4751b24bb36' },
  { title: 'Payments: Laura', hint: 'Half paid by transfer, the balance and the €1,000 deposit requested with a QR code.', href: '/staff/bookings/f2fc310b-2e14-4b72-969d-a34a8af6d006' },
  { title: 'Deposit back, minus damage: Martin', hint: '€850 of the deposit returned, €150 kept with the reason.', href: '/staff/bookings/e81ad1fa-7a9e-4a63-9aaa-40015ea0cce3' },
  { title: 'Gift voucher used: Sophie', hint: '€200 of her trip paid with a voucher bought for her.', href: '/staff/bookings/e843f2e4-f0dd-4ee8-86c7-d41cdc1169b4' },
  { title: 'Discount code: Markus', hint: 'Newsletter code ALPS50 took €50 off; paid in full.', href: '/staff/bookings/b756104f-63a9-44b7-a52b-6962bda96479' },
  { title: 'Instant booking: Hannah', hint: 'Booked and paid online in one go, no request to approve.', href: '/staff/bookings/37d194c4-33a4-4290-b6e8-6df1cd8d37b0' },
  { title: 'Special arrangement: Stefan', hint: 'Friends, family & staff: the booking starts at €0, the deposit is still asked.', href: '/staff/bookings/21a73bce-c260-471a-bfb4-5b74c83d875f' },
  { title: 'Reports', hint: 'Earnings per van, occupancy, where requests come from, gift vouchers.', href: '/staff/reports' },
]

export default function OperationsDemoControls() {
  const locale = useLocale()
  const th = useTranslations('hints')
  const [tourOpen, setTourOpen] = useState(false)
  const tourRef = useRef<HTMLDivElement>(null)
  const [screenshotMode, setScreenshotMode] = useState(false)
  useEffect(() => { try { if (sessionStorage.getItem('cf-screenshot-mode') === '1') setScreenshotMode(true) } catch { /* ignore */ } }, [])
  const [resetting, setResetting] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [restored, setRestored] = useState(false)
  const [resetError, setResetError] = useState<string | null>(null)
  const [dryRunResult, setDryRunResult] = useState<DryRunResult | null>(null)
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const shortcutsRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    document.body.classList.toggle('demo-screenshot-mode', screenshotMode)
    // Kept for this tab across reloads (demo audit 2026-12-28: it switched off when Operations reloaded).
    try { if (screenshotMode) sessionStorage.setItem('cf-screenshot-mode', '1'); else sessionStorage.removeItem('cf-screenshot-mode') } catch { /* ignore */ }
    return () => { document.body.classList.remove('demo-screenshot-mode') }
  }, [screenshotMode])

  useEffect(() => {
    if (!shortcutsOpen) return
    function handleClick(e: MouseEvent) {
      if (!shortcutsRef.current?.contains(e.target as Node)) setShortcutsOpen(false)
    }
    document.addEventListener('mousedown', handleClick)
    return () => document.removeEventListener('mousedown', handleClick)
  }, [shortcutsOpen])

  useEffect(() => {
    if (!tourOpen) return
    function handleClick(e: MouseEvent) {
      if (!tourRef.current?.contains(e.target as Node)) setTourOpen(false)
    }
    document.addEventListener('mousedown', handleClick)
    return () => document.removeEventListener('mousedown', handleClick)
  }, [tourOpen])

  function scrollTo(id: string) {
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    setShortcutsOpen(false)
  }

  async function handleReset() {
    if (resetting) return
    setResetting(true)
    setResetError(null)
    setDryRunResult(null)
    setRestored(false)
    try {
      const res = await fetch('/api/staff/demo/reset', { method: 'POST' })
      const body = await res.json()
      if (res.ok && body.dryRun) {
        setDryRunResult(body as DryRunResult)
        setResetting(false)
      } else if (res.ok) {
        window.location.reload()
      } else {
        setResetError(body.error ?? 'Reset failed')
        setResetting(false)
      }
    } catch (err) {
      console.error('[demo reset] error', err)
      setResetError('Reset failed')
      setResetting(false)
    }
  }

  async function handleConfirm() {
    if (confirming) return
    setConfirming(true)
    setResetError(null)
    try {
      const res = await fetch('/api/staff/demo/reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmRestore: true }),
      })
      const body = await res.json()
      if (res.ok && body.restored) {
        setDryRunResult(null)
        setRestored(true)
        setTimeout(() => window.location.reload(), 1500)
      } else {
        setResetError(body.error ?? 'Restore failed')
        setConfirming(false)
      }
    } catch (err) {
      console.error('[demo restore] error', err)
      setResetError('Restore failed')
      setConfirming(false)
    }
  }

  const sharedBtnStyle: React.CSSProperties = {
    fontSize: '12px',
    fontWeight: 500,
    color: '#92400e',
    background: 'transparent',
    border: '1px solid #fcd34d',
    borderRadius: 'var(--radius)',
    padding: '7px 12px',
    cursor: 'pointer',
    whiteSpace: 'nowrap',
    flexShrink: 0,
    opacity: 1,
  }

  return (
    <>
      <style>{`
        body.demo-screenshot-mode .ops-demo-banner { display: none; }
        .ops-shortcut-item:hover { background: rgb(var(--border) / 0.35) !important; }
      `}</style>
      {screenshotMode ? (
        <button
          onClick={() => setScreenshotMode(false)}
          title="Exit screenshot mode"
          style={{
            fontSize: '12px',
            fontWeight: 400,
            color: 'rgb(var(--muted))',
            background: 'transparent',
            border: 'none',
            padding: '4px 6px',
            cursor: 'pointer',
            opacity: 0.4,
            whiteSpace: 'nowrap',
            flexShrink: 0,
            letterSpacing: '0.01em',
          }}
        >
          Exit screenshot mode
        </button>
      ) : (
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', justifyContent: 'flex-end' }}>

          {/* What to try: a short guided list of the demo's best examples */}
          <div ref={tourRef} style={{ position: 'relative' }}>
            <button data-testid="demo-tour-button" onClick={() => setTourOpen(v => !v)} style={sharedBtnStyle}>
              What to try ▾
            </button>
            {tourOpen && (
              <ol data-testid="demo-tour" style={{
                position: 'absolute', top: 'calc(100% + 4px)', right: 0, zIndex: 50, margin: 0, padding: '6px 0',
                listStyle: 'none', width: 'min(320px, 90vw)', background: 'rgb(var(--surface))',
                border: '1px solid rgb(var(--border))', borderRadius: 'var(--radius)', boxShadow: 'var(--shadow)',
              }}>
                {TOUR.map((step, i) => {
                  const body = (
                    <>
                      <span style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: 'rgb(var(--text))' }}>{i + 1}. {step.title}</span>
                      <span style={{ display: 'block', fontSize: '12px', color: 'rgb(var(--muted))', marginTop: '2px', whiteSpace: 'normal' }}>{step.hint}</span>
                    </>
                  )
                  const itemStyle: React.CSSProperties = { display: 'block', width: '100%', textAlign: 'left', padding: '8px 12px', background: 'transparent', border: 'none', cursor: 'pointer', textDecoration: 'none' }
                  return (
                    <li key={step.title}>
                      {step.href ? (
                        <Link href={`/${locale}${step.href}`} data-testid={`demo-tour-step-${i + 1}`} className="ops-shortcut-item" style={itemStyle} onClick={() => setTourOpen(false)}>
                          {body}
                        </Link>
                      ) : (
                        <button data-testid={`demo-tour-step-${i + 1}`} className="ops-shortcut-item" style={itemStyle} onClick={() => { scrollTo(step.section!); setTourOpen(false) }}>
                          {body}
                        </button>
                      )}
                    </li>
                  )
                })}
              </ol>
            )}
          </div>

          {/* Demo shortcuts dropdown */}
          <div ref={shortcutsRef} style={{ position: 'relative' }}>
            <button
              onClick={() => setShortcutsOpen(v => !v)}
              style={sharedBtnStyle}
            >
              Demo shortcuts ▾
            </button>
            {shortcutsOpen && (
              <div style={{
                position: 'absolute',
                top: 'calc(100% + 4px)',
                right: 0,
                background: 'rgb(var(--surface))',
                border: '1px solid rgb(var(--border))',
                borderRadius: 'var(--radius)',
                boxShadow: 'var(--shadow)',
                zIndex: 50,
                minWidth: '152px',
                overflow: 'hidden',
              }}>
                {SHORTCUTS.map(s => (
                  <button
                    key={s.id}
                    className="ops-shortcut-item"
                    onClick={() => scrollTo(s.id)}
                    style={{
                      display: 'block',
                      width: '100%',
                      textAlign: 'left',
                      padding: '8px 12px',
                      fontSize: '12px',
                      fontWeight: 400,
                      color: 'rgb(var(--text))',
                      background: 'transparent',
                      border: 'none',
                      cursor: 'pointer',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Reset button + dry-run / confirm panel */}
          <div style={{ position: 'relative' }}>
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '2px' }}>
              <button
                onClick={handleReset}
                {...hint(th('opDemoReset'))}
                disabled={resetting || confirming}
                title="Reset demo data"
                style={{
                  ...sharedBtnStyle,
                  cursor: (resetting || confirming) ? 'not-allowed' : 'pointer',
                  opacity: (resetting || confirming) ? 0.4 : 1,
                }}
              >
                {resetting ? 'Checking…' : restored ? 'Restored!' : 'Reset demo data'}
              </button>
              {resetError && (
                <span style={{ fontSize: '12px', color: '#b91c1c', whiteSpace: 'nowrap' }}>
                  {resetError}
                </span>
              )}
            </div>

            {dryRunResult && (
              <div style={{
                position: 'absolute',
                top: 'calc(100% + 6px)',
                right: 0,
                background: 'rgb(var(--surface))',
                border: '1px solid rgb(var(--border))',
                borderRadius: 'var(--radius)',
                boxShadow: 'var(--shadow)',
                zIndex: 50,
                padding: '10px 14px',
                fontSize: '12px',
                color: 'rgb(var(--text))',
                minWidth: '320px',
              }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                  <span style={{ fontWeight: 600, color: '#92400e' }}>Dry-run — no changes made</span>
                  <button
                    onClick={() => setDryRunResult(null)}
                    style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: '13px', color: 'rgb(var(--muted))', padding: '0 0 0 8px', lineHeight: 1 }}
                  >
                    ✕
                  </button>
                </div>
                <div style={{ color: 'rgb(var(--muted))', marginBottom: '8px', fontSize: '12px' }}>
                  Snapshot: {new Date(dryRunResult.snapshotCapturedAt).toLocaleString()}
                </div>
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <thead>
                    <tr style={{ borderBottom: '1px solid rgb(var(--border))' }}>
                      <th style={{ textAlign: 'left', padding: '2px 6px 4px 0', fontWeight: 500, color: 'rgb(var(--muted))' }}>Table</th>
                      <th style={{ textAlign: 'right', padding: '2px 6px 4px', fontWeight: 500, color: 'rgb(var(--muted))' }}>Current</th>
                      <th style={{ textAlign: 'right', padding: '2px 0 4px 6px', fontWeight: 500, color: 'rgb(var(--muted))' }}>Snapshot</th>
                    </tr>
                  </thead>
                  <tbody>
                    {Object.entries(dryRunResult.counts).map(([table, { current, snapshot }]) => (
                      <tr key={table} style={{ borderBottom: '1px solid rgb(var(--border) / 0.4)' }}>
                        <td style={{ padding: '3px 6px 3px 0', fontFamily: 'monospace', fontSize: '12px' }}>{table}</td>
                        <td style={{ textAlign: 'right', padding: '3px 6px' }}>{current}</td>
                        <td style={{
                          textAlign: 'right',
                          padding: '3px 0 3px 6px',
                          color: current !== snapshot ? '#b45309' : 'inherit',
                          fontWeight: current !== snapshot ? 600 : 400,
                        }}>{snapshot}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <div style={{ marginTop: '10px', display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: '8px' }}>
                  {dryRunResult.needsConfirmation ? (
                    <>
                      <span style={{ fontSize: '12px', color: 'rgb(var(--muted))' }}>
                        Counts differ — restore to snapshot?
                      </span>
                      <button
                        onClick={handleConfirm}
                        {...hint(th('opDemoRestore'))}
                        disabled={confirming}
                        style={{
                          fontSize: '12px',
                          fontWeight: 600,
                          color: '#fff',
                          background: confirming ? '#9a3412' : '#c2410c',
                          border: 'none',
                          borderRadius: 'var(--radius)',
                          padding: '5px 12px',
                          cursor: confirming ? 'not-allowed' : 'pointer',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {confirming ? 'Restoring…' : 'Confirm Restore'}
                      </button>
                    </>
                  ) : (
                    <>
                      <span style={{ fontSize: '12px', color: '#047857' }}>
                        All counts match snapshot
                      </span>
                      <button
                        onClick={handleConfirm}
                        {...hint(th('opDemoRestore'))}
                        disabled={confirming}
                        style={{
                          fontSize: '12px',
                          fontWeight: 500,
                          color: '#374151',
                          background: 'transparent',
                          border: '1px solid rgb(var(--border))',
                          borderRadius: 'var(--radius)',
                          padding: '5px 12px',
                          cursor: confirming ? 'not-allowed' : 'pointer',
                          whiteSpace: 'nowrap',
                          opacity: confirming ? 0.4 : 1,
                        }}
                      >
                        {confirming ? 'Restoring…' : 'Restore anyway'}
                      </button>
                    </>
                  )}
                </div>
              </div>
            )}
          </div>

          <button
            onClick={() => setScreenshotMode(true)}
            title="Hide demo labels for screenshots"
            style={sharedBtnStyle}
          >
            Screenshot mode
          </button>
        </div>
      )}
    </>
  )
}
