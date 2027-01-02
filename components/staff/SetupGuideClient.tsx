'use client'

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useLocale, useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import type { GuideStep, GuideAddon, SetupGuide, SetupState } from '@/lib/staff/getSetupProgress'
import WebmasterLinkButton from '@/components/staff/WebmasterLinkButton'
import { hint } from '@/lib/ui/hint'

// Setup guide (154). Progress lives in company_settings.setup_state (own company, manager session):
// skipped steps move to "Come back to these"; steps CamperFlow can't detect are ticked by hand.

const card: React.CSSProperties = { padding: 'var(--space-4)', border: '1px solid rgb(var(--border))', borderRadius: 'var(--radius)', display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }
const small: React.CSSProperties = { fontSize: '13px', padding: '6px 12px' }
const muted: React.CSSProperties = { fontSize: '13px', color: 'rgb(var(--muted))', margin: 0 }

export default function SetupGuideClient({ guide }: { guide: SetupGuide }) {
  const t = useTranslations('staff.setupGuide')
  const tHint = useTranslations('hints')
  const locale = useLocale()
  const router = useRouter()
  const supabase = useMemo(() => createClient(), [])
  const [state, setState] = useState<SetupState>(guide.state)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const save = async (next: SetupState, refresh = true) => {
    setBusy(true)
    setError('')
    const { error: e } = await supabase.from('company_settings').update({ setup_state: next }).eq('id', guide.companyId)
    setBusy(false)
    if (e) { setError(t('saveError')); return }
    setState(next)
    if (refresh) router.refresh()
  }

  // The first visit marks the guide as seen, so Operations stops sending the company here.
  useEffect(() => {
    if (!guide.state.seen) void save({ ...guide.state, seen: true }, false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const steps = guide.steps.map((s) => ({
    ...s,
    done: s.manual ? state.done.includes(s.key) : s.canMarkDone ? !!s.autoDone || state.done.includes(s.key) : s.done,
  }))
  // Pages opened from here show "Setup step X of N" and "Back to setup guide" (SetupStepBanner).
  const guideHref = (s: GuideStep) => {
    const [path, hash] = s.href.split('#')
    const n = steps.findIndex((x) => x.key === s.key) + 1
    return `${path}${path.includes('?') ? '&' : '?'}setup=${s.key}&step=${n}&of=${steps.length}${hash ? `#${hash}` : ''}`
  }
  const skipped = new Set(state.skipped)
  const todo = steps.filter((s) => !s.done && !skipped.has(s.key))
  const later = steps.filter((s) => !s.done && skipped.has(s.key))
  const done = steps.filter((s) => s.done)
  const required = steps.filter((s) => s.required)
  const requiredDone = required.filter((s) => s.done).length

  const without = (list: string[], key: string) => list.filter((k) => k !== key)
  const skip = (key: string) => save({ ...state, seen: true, skipped: [...without(state.skipped, key), key] })
  const unskip = (key: string) => save({ ...state, seen: true, skipped: without(state.skipped, key) })
  const markDone = (key: string) => save({ ...state, seen: true, done: [...without(state.done, key), key], skipped: without(state.skipped, key) })
  const undoDone = (key: string) => save({ ...state, seen: true, done: without(state.done, key) })

  // Add-ons step: what each paid add-on unlocks and whether it is on, in trial or off.
  const addonState = (a: GuideAddon) => a.state === 'trial' ? t('addons.trial', { days: a.days }) : t(`addons.state.${a.state}`)
  const addonList = (
    <ul data-testid="guide-addons" style={{ listStyle: 'none', padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
      {guide.addons.map((a) => (
        <li key={a.key} data-testid={`guide-addon-${a.key}`} data-state={a.state}
          style={{ border: '1px solid rgb(var(--border))', borderRadius: 'var(--radius)', padding: 'var(--space-3)', display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
            <strong style={{ fontSize: 14 }}>{t(`addons.${a.key}.name`)}</strong>
            <span style={{ fontSize: 13, fontWeight: 600, color: a.state === 'off' ? 'rgb(var(--muted))' : 'rgb(var(--success))' }}>{addonState(a)}</span>
          </div>
          <span style={{ fontSize: 13 }}>{t(`addons.${a.key}.unlocks`)}</span>
          <span style={muted}>{t(`addons.${a.key}.forWho`)}</span>
        </li>
      ))}
    </ul>
  )
  const lockedList = guide.locked.length > 0 && (
    <section data-testid="guide-locked" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
      <h2 style={{ fontSize: '18px', margin: 0 }}>{t('lockedTitle')}</h2>
      <p style={muted}>{t('lockedHelp')}</p>
      {guide.locked.map((l) => (
        <div key={l.key} data-testid={`guide-locked-${l.key}`} data-addon={l.addon} style={{ ...card, flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', opacity: 0.85 }}>
          <span aria-hidden style={{ fontSize: 16 }}>🔒</span>
          <div style={{ flex: 1, minWidth: 180 }}>
            <strong>{t(`steps.${l.key}.title`)}</strong>
            <p style={muted}>{t('lockedReason', { addon: t(`addons.${l.addon}.name`) })}</p>
          </div>
          <Link href={`/${locale}/staff/settings/billing#your-plan-addons`} className="btn btn-secondary" data-testid={`guide-locked-open-${l.key}`} {...hint(tHint('stPlanAddonsLink'))} style={{ ...small, textDecoration: 'none' }}>{t('lockedOpen')}</Link>
        </div>
      ))}
    </section>
  )

  const meta = (s: GuideStep) => (
    <span style={{ fontSize: '12px', color: 'rgb(var(--muted))' }}>
      <span data-testid={`guide-badge-${s.key}`} style={{ fontWeight: 600, color: s.required ? 'rgb(var(--brand))' : 'rgb(var(--muted))' }}>
        {s.required ? t('required') : t('optional')}
      </span>{' · '}{t('minutes', { n: s.minutes })}
    </span>
  )

  const laterList = later.length > 0 && (
    <section data-testid="guide-later" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
      <h2 style={{ fontSize: '18px', margin: 0 }}>{t('laterTitle')}</h2>
      <p style={muted}>{t('laterHelp')}</p>
      {later.map((s) => (
        <div key={s.key} data-testid={`guide-later-${s.key}`} style={{ ...card, flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap' }}>
          <div style={{ flex: 1, minWidth: 180 }}>
            <strong>{t(`steps.${s.key}.title`)}</strong>
            <div>{meta(s)}</div>
          </div>
          <Link href={guideHref(s)} className="btn btn-primary" data-testid={`guide-open-${s.key}`} {...hint(tHint('stSetupOpen'))} style={{ ...small, textDecoration: 'none' }}>{t('open')}</Link>
          <button type="button" className="btn btn-secondary" disabled={busy} data-testid={`guide-unskip-${s.key}`} {...hint(tHint('stSetupUnskip'))} onClick={() => unskip(s.key)} style={small}>{t('backToList')}</button>
        </div>
      ))}
    </section>
  )

  return (
    <div className="surface page-surface" data-testid="setup-guide" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
      <div>
        <h1 style={{ fontSize: '28px', margin: 0 }}>{t('title')}</h1>
        <p style={{ ...muted, fontSize: '14px', marginTop: 6 }}>{t('intro')}</p>
        {/* Onboarding call checklist (support access PR 2): the same setup on one page, for a call. */}
        <p style={{ fontSize: '14px', marginTop: 6 }}><Link href={`/${locale}/staff/setup/call`} data-testid="guide-call-link">{t('callLink')}</Link></p>
        <p data-testid="guide-progress" data-done={requiredDone} data-total={required.length} style={{ ...muted, marginTop: 'var(--space-3)' }}>
          {t('progress', { done: requiredDone, total: required.length })}
        </p>
        <div aria-hidden style={{ marginTop: 6, width: '100%', maxWidth: 320, height: 6, borderRadius: 3, background: 'rgb(var(--border))' }}>
          <div style={{ width: `${required.length ? Math.round((requiredDone / required.length) * 100) : 100}%`, height: '100%', borderRadius: 3, background: 'rgb(var(--success))' }} />
        </div>
        {error && <p role="alert" style={{ color: 'rgb(var(--danger))', fontSize: 14 }}>{error}</p>}
      </div>

      {todo.length === 0 && (
        <div data-testid={later.length ? 'guide-nearly' : 'guide-ready'} style={{ ...card, borderColor: 'rgb(var(--success))' }}>
          <strong>{later.length ? t('nearlyTitle', { count: later.length }) : t('readyTitle')}</strong>
          <p style={muted}>{later.length ? t('nearlyHelp') : t('readyHelp')}</p>
        </div>
      )}
      {todo.length === 0 && laterList}

      {todo.length > 0 && (
        <section data-testid="guide-todo" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          {todo.map((s, i) => (
            <div key={s.key} id={`step-${s.key}`} data-testid={`guide-step-${s.key}`} data-next={i === 0 ? 'true' : 'false'}
              style={{ ...card, ...(i === 0 ? { border: '1.5px solid rgb(var(--brand) / 0.6)' } : {}) }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
                <strong style={{ fontSize: '16px' }}>{i === 0 && <span style={{ color: 'rgb(var(--brand))' }}>{t('next')} · </span>}{t(`steps.${s.key}.title`)}</strong>
                {meta(s)}
              </div>
              <p style={{ margin: 0, fontSize: '14px', color: 'rgb(var(--text))' }}>{t(`steps.${s.key}.help`)}</p>
              {s.key === 'addons' && addonList}
              {s.key === 'website' && (
                <>
                  <ol data-testid="guide-website-checklist" style={{ margin: 0, paddingLeft: 20, fontSize: 14, lineHeight: 1.7 }}>
                    <li>{t('steps.website.item1')}</li>
                    <li>{t('steps.website.item2')}</li>
                    <li>{t('steps.website.item3')}</li>
                  </ol>
                  <WebmasterLinkButton />
                </>
              )}
              <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
                <Link href={guideHref(s)} className="btn btn-primary" data-testid={`guide-open-${s.key}`} {...hint(tHint('stSetupOpen'))} style={{ ...small, textDecoration: 'none' }}>{t('open')}</Link>
                {s.manual && (
                  <button {...hint(tHint('setupMarkDone'))} type="button" className="btn btn-secondary" disabled={busy} data-testid={`guide-done-${s.key}`} onClick={() => markDone(s.key)} style={small}>{t('markDone')}</button>
                )}
                {s.canMarkDone && (
                  <button {...hint(tHint('setupJustMe'))} type="button" className="btn btn-secondary" disabled={busy} data-testid={`guide-just-me-${s.key}`} onClick={() => markDone(s.key)} style={small}>{t('justMe')}</button>
                )}
                <button {...hint(tHint('setupSkip'))} type="button" className="btn btn-secondary" disabled={busy} data-testid={`guide-skip-${s.key}`} onClick={() => skip(s.key)} style={small}>{t('skip')}</button>
              </div>
            </div>
          ))}
        </section>
      )}
      {todo.length > 0 && laterList}
      {lockedList}

      {done.length > 0 && (
        <details data-testid="guide-done-list">
          <summary style={{ cursor: 'pointer', fontWeight: 600 }}>{t('doneTitle', { count: done.length })}</summary>
          <ul style={{ listStyle: 'none', padding: 0, margin: 'var(--space-2) 0 0', display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
            {done.map((s) => (
              <li key={s.key} data-testid={`guide-done-item-${s.key}`} style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', fontSize: 14, flexWrap: 'wrap' }}>
                <span aria-hidden style={{ color: 'rgb(var(--success))', fontWeight: 700 }}>✓</span>
                <span style={{ flex: 1 }}>{t(`steps.${s.key}.title`)}</span>
                <Link href={guideHref(s)} {...hint(tHint('stSetupOpen'))} style={{ color: 'rgb(var(--brand))' }}>{t('change')}</Link>
                {(s.manual || (s.canMarkDone && !s.autoDone && state.done.includes(s.key))) && (
                  <button type="button" disabled={busy} data-testid={`guide-undo-${s.key}`} {...hint(tHint('stSetupUndo'))} onClick={() => undoDone(s.key)}
                    style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', color: 'rgb(var(--muted))', fontSize: 13 }}>{t('undo')}</button>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}
