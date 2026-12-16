'use client'

import { useState, useSyncExternalStore } from 'react'
import Link from 'next/link'
import { useParams } from 'next/navigation'
import { useTranslations } from 'next-intl'
import type { SetupProgress } from '@/lib/staff/getSetupProgress'

const HIDE_EVENT = 'cf-setup-hidden'

function subscribe(cb: () => void) {
  window.addEventListener('storage', cb)
  window.addEventListener(HIDE_EVENT, cb)
  return () => { window.removeEventListener('storage', cb); window.removeEventListener(HIDE_EVENT, cb) }
}

function readHidden(key: string): 'hidden' | 'shown' {
  try { return window.localStorage.getItem(key) === '1' ? 'hidden' : 'shown' } catch { return 'shown' }
}

/** "Getting started" card on Operations (managers only). Hidden when everything is done, or
 *  after "Hide" (remembered in this browser per company). */
export default function SetupChecklist({ progress }: { progress: SetupProgress }) {
  const t = useTranslations('staff.operations.setup')
  const { locale } = useParams<{ locale: string }>()
  const storageKey = `cf-setup-hidden-${progress.companyId}`
  // 'unknown' on the server and during hydration, so the card never flashes for hidden users.
  const state = useSyncExternalStore(subscribe, () => readHidden(storageKey), () => 'unknown' as const)
  // Compact (density audit): finished steps stay in the list but hidden until "Show done".
  const [showDone, setShowDone] = useState(false)

  const { steps, defaults: d } = progress
  const done = steps.filter((s) => s.done).length
  if (state !== 'shown' || done === steps.length) return null

  const hide = () => {
    try { window.localStorage.setItem(storageKey, '1') } catch { /* private mode */ }
    window.dispatchEvent(new Event(HIDE_EVENT))
  }

  const base = `/${locale}/staff`
  const hasPrices = steps.some((s) => s.key === 'prices')
  const hasTerms = steps.some((s) => s.key === 'terms')
  const optional: { key: string; text: string; href: string }[] = [
    ...(hasTerms ? [{
      key: 'signing',
      text: t('defaults.signing', { individual: t(`defaults.mode.${d.signingIndividual}`), company: t(`defaults.mode.${d.signingCompany}`) }),
      href: `${base}/settings/terms#contracts`,
    }, {
      key: 'lawyer',
      text: d.lawyerCheck ? t('defaults.lawyerChecked') : t('defaults.lawyerNone'),
      href: `${base}/settings/terms#lawyer`,
    }] : []),
    { key: 'driver', text: d.driverLimits ? t('defaults.driverSet') : t('defaults.driverNone'), href: `${base}/company#driver-requirements` },
    ...(hasPrices ? [
      { key: 'widget', text: d.widgetPrices ? t('defaults.widgetShown') : t('defaults.widgetHidden'), href: `${base}/pricing#pricing-general` },
      { key: 'seasons', text: d.seasons > 0 ? t('defaults.seasons', { count: d.seasons }) : t('defaults.seasonsNone'), href: `${base}/pricing#seasons` },
    ] : []),
  ]

  return (
    <div className="surface" data-testid="setup-checklist" data-done={done} data-total={steps.length}
      style={{ padding: 'var(--space-6)', border: '1.5px solid rgb(var(--brand) / 0.5)' }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 'var(--space-3)' }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <h2 style={{ fontSize: '18px', fontWeight: 600, margin: 0, color: 'rgb(var(--text))' }}>{t('title')}</h2>
          <p style={{ margin: '6px 0 0', fontSize: '13px', color: 'rgb(var(--muted))' }}>
            {t('progress', { done, total: steps.length })}
          </p>
          <div aria-hidden data-testid="setup-progress-bar" style={{ marginTop: '8px', width: '220px', maxWidth: '100%', height: '6px', borderRadius: '3px', background: 'rgb(var(--border))' }}>
            <div style={{ width: `${Math.round((done / steps.length) * 100)}%`, height: '100%', borderRadius: '3px', background: 'rgb(var(--success))' }} />
          </div>
          <Link href={`${base}/setup`} data-testid="setup-open-guide"
            style={{ display: 'inline-block', marginTop: '6px', marginRight: '12px', fontSize: '13px', fontWeight: 600, color: 'rgb(var(--brand))' }}>{t('openGuide')}</Link>
          <Link href={`${base}/settings/terms#documents`} data-testid="setup-import"
            style={{ display: 'inline-block', marginTop: '6px', fontSize: '13px', color: 'rgb(var(--brand))' }}>{t('importLink')}</Link>
        </div>
        <button type="button" className="btn btn-secondary" onClick={hide} data-testid="setup-hide"
          style={{ fontSize: '13px', padding: '4px 10px', flexShrink: 0 }}>{t('hide')}</button>
      </div>

      <ol style={{ listStyle: 'none', padding: 0, margin: 'var(--space-4) 0 0', display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
        {steps.map((s) => (
          <li key={s.key} data-testid={`setup-step-${s.key}`} data-done={s.done ? 'true' : 'false'}
            style={{ display: s.done && !showDone ? 'none' : 'flex', alignItems: 'center', gap: 'var(--space-3)', padding: 'var(--space-3)',
              border: '1px solid rgb(var(--border))', borderRadius: 'var(--radius)' }}>
            <span aria-hidden style={{ width: '22px', height: '22px', borderRadius: '50%', flexShrink: 0, display: 'inline-flex',
              alignItems: 'center', justifyContent: 'center', fontSize: '13px', fontWeight: 700,
              background: s.done ? 'rgb(var(--success))' : 'transparent', color: s.done ? '#fff' : 'rgb(var(--muted))',
              border: s.done ? 'none' : '1.5px solid rgb(var(--border))' }}>{s.done ? '✓' : ''}</span>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontWeight: 600, color: 'rgb(var(--text))', textDecoration: s.done ? 'line-through' : 'none' }}>
                {t(`steps.${s.key}.title`)}
              </div>
              {!s.done && <div style={{ fontSize: '13px', color: 'rgb(var(--muted))' }}>{t(`steps.${s.key}.help`)}</div>}
            </div>
            {!s.done && (
              <Link href={s.href} className="btn btn-primary" data-testid={`setup-go-${s.key}`}
                style={{ fontSize: '13px', padding: '6px 12px', flexShrink: 0, textDecoration: 'none' }}>{t('go')}</Link>
            )}
          </li>
        ))}
      </ol>
      {done > 0 && (
        <button type="button" data-testid="setup-show-done" onClick={() => setShowDone((v) => !v)}
          style={{ marginTop: 'var(--space-2)', background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontSize: '13px', color: 'rgb(var(--brand))' }}>
          {showDone ? t('hideDone') : t('showDone', { count: done })}
        </button>
      )}

      <details style={{ marginTop: 'var(--space-4)' }} data-testid="setup-optional">
        <summary style={{ cursor: 'pointer', fontSize: '14px', fontWeight: 600, color: 'rgb(var(--text))' }}>{t('optionalTitle')}</summary>
        <p style={{ margin: '6px 0 var(--space-2)', fontSize: '13px', color: 'rgb(var(--muted))' }}>{t('optionalHelp')}</p>
        <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
          {optional.map((o) => (
            <li key={o.key} data-testid={`setup-default-${o.key}`} style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--space-3)', fontSize: '14px' }}>
              <span style={{ color: 'rgb(var(--text))' }}>{o.text}</span>
              <Link href={o.href} style={{ color: 'rgb(var(--brand))', flexShrink: 0 }}>{t('change')}</Link>
            </li>
          ))}
        </ul>
      </details>
    </div>
  )
}
