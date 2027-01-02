'use client'

import { useSyncExternalStore } from 'react'
import Link from 'next/link'
import { useParams } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { hint } from '@/lib/ui/hint'
import type { SetupGuide, GuideStep } from '@/lib/staff/getSetupProgress'
import { useStaffKind } from '@/components/staff/useCanManage'

const HIDE_EVENT = 'cf-setup-hidden'

function subscribe(cb: () => void) {
  window.addEventListener('storage', cb)
  window.addEventListener(HIDE_EVENT, cb)
  return () => { window.removeEventListener('storage', cb); window.removeEventListener(HIDE_EVENT, cb) }
}

function readHidden(key: string): 'hidden' | 'shown' {
  try { return window.localStorage.getItem(key) === '1' ? 'hidden' : 'shown' } catch { return 'shown' }
}

/** "Getting started" card on Operations (managers only). Settings audit fix 8: it shows the Setup
 *  guide's own list (same steps and count as /staff/setup), with the next 3 steps to do. Hidden once
 *  every required step is done (optional steps alone don't bring it back for set-up companies), when
 *  nothing is left to do (done or put off for later), or after "Hide" (remembered per company). */
export default function SetupChecklist({ guide }: { guide: SetupGuide }) {
  const t = useTranslations('staff.operations.setup')
  const tg = useTranslations('staff.setupGuide')
  const th = useTranslations('hints')
  const { locale } = useParams<{ locale: string }>()
  const storageKey = `cf-setup-hidden-${guide.companyId}`
  // 251: the card leads to set-up pages, so only people with set-up rights see it.
  const kind = useStaffKind()
  // 'unknown' on the server and during hydration, so the card never flashes for hidden users.
  const state = useSyncExternalStore(subscribe, () => readHidden(storageKey), () => 'unknown' as const)
  const { steps, defaults: d, state: guideState } = guide
  const skipped = new Set(guideState.skipped)
  const todo = steps.filter((s) => !s.done && !skipped.has(s.key))
  const required = steps.filter((s) => s.required)
  const done = required.filter((s) => s.done).length
  if (state !== 'shown' || todo.length === 0 || done >= required.length || (kind !== null && !kind.setup)) return null
  const next = todo.slice(0, 3)
  // Same link as the guide's "Open" button, so the page shows the "back to the setup guide" banner.
  const guideHref = (s: GuideStep) => {
    const [path, hash] = s.href.split('#')
    const n = steps.findIndex((x) => x.key === s.key) + 1
    return `${path}${path.includes('?') ? '&' : '?'}setup=${s.key}&step=${n}&of=${steps.length}${hash ? `#${hash}` : ''}`
  }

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

  // Quick tidy (usability audit 2026-12-31): one line on Operations; tap it to see the next steps.
  return (
    <div className="surface" data-testid="setup-checklist" data-done={done} data-total={required.length} data-todo={todo.length}
      style={{ padding: 'var(--space-3) var(--space-4)', border: '1px solid rgb(var(--brand) / 0.4)' }}>
      <details data-testid="setup-expand">
        <summary data-testid="setup-summary" {...hint(th('opSetupToggle'))} style={{ cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 'var(--space-3)', listStyle: 'none', minHeight: '32px' }}>
          <span style={{ fontWeight: 600, color: 'rgb(var(--text))' }}>{t('title')}</span>
          <span style={{ fontSize: '13px', color: 'rgb(var(--muted))' }}>{tg('progress', { done, total: required.length })}</span>
          <span aria-hidden data-testid="setup-progress-bar" style={{ flex: '1 1 60px', maxWidth: '160px', height: '6px', borderRadius: '3px', background: 'rgb(var(--border))' }}>
            <span style={{ display: 'block', width: `${required.length ? Math.round((done / required.length) * 100) : 100}%`, height: '100%', borderRadius: '3px', background: 'rgb(var(--success))' }} />
          </span>
          <span style={{ marginLeft: 'auto', fontSize: '13px', fontWeight: 600, color: 'rgb(var(--brand))', whiteSpace: 'nowrap' }}>{t('continue')} ›</span>
        </summary>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 'var(--space-3)', marginTop: 'var(--space-3)', flexWrap: 'wrap' }}>
        <div>
          <Link href={`${base}/setup`} data-testid="setup-open-guide"
            style={{ display: 'inline-block', marginRight: '12px', fontSize: '13px', fontWeight: 600, color: 'rgb(var(--brand))' }}>{t('openGuide')}</Link>
          <Link href={`${base}/settings/terms#documents`} data-testid="setup-import" {...hint(th('opSetupImport'))}
            style={{ display: 'inline-block', fontSize: '13px', color: 'rgb(var(--brand))' }}>{t('importLink')}</Link>
        </div>
        <button type="button" className="btn btn-secondary" onClick={hide} data-testid="setup-hide" {...hint(th('opSetupHide'))}
          style={{ fontSize: '13px', padding: '4px 10px', flexShrink: 0 }}>{t('hide')}</button>
      </div>

      <ol style={{ listStyle: 'none', padding: 0, margin: 'var(--space-4) 0 0', display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
        {next.map((s) => (
          <li key={s.key} data-testid={`setup-step-${s.key}`} data-done="false"
            style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', padding: 'var(--space-3)',
              border: '1px solid rgb(var(--border))', borderRadius: 'var(--radius)' }}>
            <span aria-hidden style={{ width: '22px', height: '22px', borderRadius: '50%', flexShrink: 0, display: 'inline-flex',
              border: '1.5px solid rgb(var(--border))' }} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontWeight: 600, color: 'rgb(var(--text))' }}>
                {tg(`steps.${s.key}.title`)}
              </div>
              <div style={{ fontSize: '13px', color: 'rgb(var(--muted))' }}>{tg(`steps.${s.key}.help`)}</div>
            </div>
            <Link href={guideHref(s)} className="btn btn-primary" data-testid={`setup-go-${s.key}`} {...hint(th('opSetupGo'))}
              style={{ fontSize: '13px', padding: '6px 12px', flexShrink: 0, textDecoration: 'none' }}>{t('go')}</Link>
          </li>
        ))}
      </ol>
      {todo.length > next.length && (
        <Link href={`/${locale}/staff/setup`} data-testid="setup-more"
          style={{ display: 'inline-block', marginTop: 'var(--space-2)', fontSize: '13px', color: 'rgb(var(--brand))' }}>
          {t('moreSteps', { count: todo.length - next.length })}
        </Link>
      )}

      <details style={{ marginTop: 'var(--space-4)' }} data-testid="setup-optional">
        <summary style={{ cursor: 'pointer', fontSize: '14px', fontWeight: 600, color: 'rgb(var(--text))' }}>{t('optionalTitle')}</summary>
        <p style={{ margin: '6px 0 var(--space-2)', fontSize: '13px', color: 'rgb(var(--muted))' }}>{t('optionalHelp')}</p>
        <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
          {optional.map((o) => (
            <li key={o.key} data-testid={`setup-default-${o.key}`} style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--space-3)', fontSize: '14px' }}>
              <span style={{ color: 'rgb(var(--text))' }}>{o.text}</span>
              <Link href={o.href} {...hint(th('opSetupChange'))} style={{ color: 'rgb(var(--brand))', flexShrink: 0 }}>{t('change')}</Link>
            </li>
          ))}
        </ul>
      </details>
      </details>
    </div>
  )
}
