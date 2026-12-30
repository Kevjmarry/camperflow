'use client'

import { useEffect, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { OWN_TEXT_LOCALES, SWITCHABLE, type EmailKey } from '@/lib/guestMessages/settings'
import {
  BODY_MAX, SUBJECT_MAX, TEMPLATE_BLOCKS, TEMPLATE_FIELDS, blockProblems, blockToken, protectBlocks, restoreBlocks,
  type BlockKey, type TemplateKey,
} from '@/lib/guestMessages/templates'
import type { SettingRow } from './GuestMessageEditor'
import { hint } from '@/lib/ui/hint'

// Whole-e-mail editor (Kevin, 2026-12-22; migration 211): the guest e-mail's subject and text in one
// box, ready to rewrite. Locked lines (⟦Booking details⟧ …) can be moved but not removed or changed.
// Shows in the e-mail as it is typed (onDraft), saves by itself 1.5 s after typing stops, then
// translates into the other languages, except one changed by hand (auto_langs).

type Lang = typeof OWN_TEXT_LOCALES[number]
type Pair = { subject: string | null; body: string | null } // null = CamperFlow's text
export type TemplateDefaults = { defaultSubject: string; defaultBody: string }

const helper: React.CSSProperties = { margin: 0, color: 'rgb(var(--muted))', fontSize: '13px' }
const SAVE_AFTER_MS = 1500

export default function GuestMessageTemplateEditor({ companyId, messageKey, lang, canEdit, row, defaults, onSaved, onDraft }: {
  companyId: string; messageKey: TemplateKey; lang: Lang; canEdit: boolean; row: SettingRow | null
  /** CamperFlow's subject and text in this language (from the preview). */
  defaults: TemplateDefaults | null
  onSaved: (row: SettingRow) => void
  onDraft?: (lang: Lang, pair: Pair) => void
}) {
  const t = useTranslations('guestMessages.edit')
  const tHint = useTranslations('hints')
  const tb = useTranslations('guestMessages.blocks')
  const switchable = SWITCHABLE.includes(messageKey as EmailKey)
  const blocks = TEMPLATE_BLOCKS[messageKey]
  const label = (b: BlockKey) => `⟦${tb(b)}⟧`
  const toDisplay = (s: string) => s.replace(/\[\[([a-z_]+)\]\]/g, (m, k: string) => ((blocks as readonly string[]).includes(k) ? label(k as BlockKey) : m))
  const toStore = (s: string) => blocks.reduce((acc, b) => acc.split(label(b)).join(blockToken(b)), s)

  const r = row as Record<string, unknown> | null
  const fromRow = () => Object.fromEntries(OWN_TEXT_LOCALES.map((l) => [l, {
    subject: (r?.[`subject_${l}`] as string | null) ?? null, body: (r?.[`body_${l}`] as string | null) ?? null,
  }])) as Record<Lang, Pair>
  const autoFromRow = () => new Set<Lang>(((row?.auto_langs ?? []) as string[]).filter((l): l is Lang => (OWN_TEXT_LOCALES as readonly string[]).includes(l)))
  const [pairs, setPairs] = useState<Record<Lang, Pair>>(fromRow)
  const [auto, setAuto] = useState<Set<Lang>>(autoFromRow)
  const [autoSend, setAutoSend] = useState(row?.auto_send !== false)
  const [busy, setBusy] = useState<'' | 'save' | 'translate'>('')
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [confirmReset, setConfirmReset] = useState(false)
  const pairsRef = useRef(pairs); const autoRef = useRef(auto); const autoSendRef = useRef(autoSend)
  const touched = useRef(false); const seq = useRef(0)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingSrc = useRef<Lang | null>(null)
  const persistRef = useRef<(src: Lang, translate: boolean) => Promise<void>>(async () => {})

  useEffect(() => {
    if (touched.current) return
    const p = fromRow(); const a = autoFromRow()
    pairsRef.current = p; autoRef.current = a; autoSendRef.current = row?.auto_send !== false
    setPairs(p); setAuto(a); setAutoSend(row?.auto_send !== false)
  }, [row]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => {
    if (timer.current && pendingSrc.current) { clearTimeout(timer.current); void persistRef.current(pendingSrc.current, true) }
  }, [])

  const apply = (p: Record<Lang, Pair>, a: Set<Lang>) => { pairsRef.current = p; autoRef.current = a; setPairs(p); setAuto(a) }

  const write = async () => {
    const p = pairsRef.current
    const clean = (s: string | null, max: number) => (s && s.trim() ? s.trim().slice(0, max) : null)
    const cols: Record<string, unknown> = {}
    for (const l of OWN_TEXT_LOCALES) {
      cols[`subject_${l}`] = clean(p[l].subject, SUBJECT_MAX)
      cols[`body_${l}`] = clean(p[l].body, BODY_MAX)
      // The older own paragraph is part of the whole text once that is saved.
      cols[`text_${l}`] = p[l].body ? null : ((r?.[`text_${l}`] as string | null) ?? null)
    }
    const next = {
      message_key: messageKey, auto_send: switchable ? autoSendRef.current : true,
      auto_langs: OWN_TEXT_LOCALES.filter((l) => autoRef.current.has(l) && (p[l].body || p[l].subject)), ...cols,
    } as SettingRow
    const { error } = await createClient().from('guest_message_settings')
      .upsert({ company_id: companyId, ...next, updated_at: new Date().toISOString() }, { onConflict: 'company_id,message_key' })
    if (!error) onSaved(next)
    return !error
  }

  /** The text of `src` in the target languages; a translation that lost a locked line is dropped. */
  const translateInto = async (src: Lang, targets: Lang[]) => {
    const p = pairsRef.current[src]
    const texts = [p.body ?? '', p.subject ?? ''].map(protectBlocks)
    const res = await fetch('/api/staff/translate', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source: src, targets, texts: p.subject ? texts : texts.slice(0, 1) }),
    })
    const body = await res.json().catch(() => null) as { translations?: Record<string, string[]> } | null
    if (!res.ok || !body?.translations) throw new Error('failed')
    const out: Partial<Record<Lang, Pair>> = {}
    for (const l of targets) {
      const [b, s] = body.translations[l] ?? []
      const tb2 = restoreBlocks(String(b ?? '')).slice(0, BODY_MAX)
      const pr = blockProblems(messageKey, tb2)
      if (!tb2.trim() || pr.missing.length || pr.doubled.length) continue
      out[l] = { body: tb2, subject: p.subject ? String(s ?? '').slice(0, SUBJECT_MAX) || null : null }
    }
    return out
  }

  const persist = async (src: Lang, translate: boolean) => {
    timer.current = null; pendingSrc.current = null
    const mine = ++seq.current
    setBusy('save'); setMsg(null)
    if (!(await write())) { if (mine === seq.current) { setBusy(''); setMsg({ ok: false, text: t('saveFailed') }) } return }
    const p = pairsRef.current
    const targets = translate && p[src].body ? OWN_TEXT_LOCALES.filter((l) => l !== src && (p[l].body === null || autoRef.current.has(l))) : []
    if (!targets.length) { if (mine === seq.current) { setBusy(''); setMsg({ ok: true, text: t('saved') }) } return }
    setBusy('translate')
    try {
      const got = await translateInto(src, targets)
      if (mine !== seq.current) return
      const done = targets.filter((l) => got[l])
      const np = { ...pairsRef.current }; const na = new Set(autoRef.current)
      for (const l of done) { np[l] = got[l]!; na.add(l); onDraft?.(l, got[l]!) }
      apply(np, na)
      const ok = await write()
      if (mine !== seq.current) return
      setBusy('')
      setMsg(!ok ? { ok: false, text: t('saveFailed') }
        : done.length ? { ok: true, text: t('savedTranslated', { langs: done.map((l) => l.toUpperCase()).join(', ') }) }
        : { ok: false, text: t('translateFailed') })
    } catch {
      if (mine !== seq.current) return
      setBusy(''); setMsg({ ok: false, text: t('translateFailed') })
    }
  }
  persistRef.current = persist

  const schedule = (src: Lang) => {
    if (timer.current) clearTimeout(timer.current)
    pendingSrc.current = src
    timer.current = setTimeout(() => void persist(src, true), SAVE_AFTER_MS)
  }
  const stopTimer = () => { if (timer.current) clearTimeout(timer.current); timer.current = null; pendingSrc.current = null }

  const cur = pairs[lang]
  const bodyStore = cur.body ?? defaults?.defaultBody ?? ''
  const subjectStore = cur.subject ?? defaults?.defaultSubject ?? ''
  const problems = blockProblems(messageKey, bodyStore)
  const broken = problems.missing.length > 0 || problems.doubled.length > 0

  const change = (patch: Partial<Pair>) => {
    touched.current = true
    const now = pairsRef.current[lang]
    const next: Pair = {
      subject: patch.subject !== undefined ? patch.subject : now.subject ?? defaults?.defaultSubject ?? null,
      body: patch.body !== undefined ? patch.body : now.body ?? defaults?.defaultBody ?? null,
    }
    const na = new Set(autoRef.current); na.delete(lang) // changed by hand: kept from now on
    apply({ ...pairsRef.current, [lang]: next }, na)
    onDraft?.(lang, next)
    setMsg(null); setConfirmReset(false)
    const pr = blockProblems(messageKey, next.body ?? '')
    if (pr.missing.length || pr.doubled.length) { stopTimer(); return } // not saved until fixed
    schedule(lang)
  }

  const putBack = (b: BlockKey) => change({ body: `${bodyStore.trimEnd()}\n\n${blockToken(b)}` })

  const onSwitch = (on: boolean) => {
    touched.current = true
    autoSendRef.current = on; setAutoSend(on)
    const src = pendingSrc.current
    if (timer.current && src) { clearTimeout(timer.current); void persist(src, true) } else void persist(lang, false)
  }

  const reset = async () => {
    if (!confirmReset) { setConfirmReset(true); return }
    setConfirmReset(false); stopTimer(); touched.current = true
    const empty = Object.fromEntries(OWN_TEXT_LOCALES.map((l) => [l, { subject: null, body: null }])) as Record<Lang, Pair>
    apply(empty, new Set())
    for (const l of OWN_TEXT_LOCALES) onDraft?.(l, { subject: null, body: null })
    ++seq.current
    setBusy('save'); const ok = await write(); setBusy('')
    setMsg(ok ? { ok: true, text: t('resetDone') } : { ok: false, text: t('saveFailed') })
  }

  // "Translate again" for a language changed by hand, from another one written by hand.
  const handOthers = OWN_TEXT_LOCALES.filter((l) => l !== lang && pairs[l].body !== null && !auto.has(l))
  const againFrom: Lang | null = handOthers.includes('sk') ? 'sk' : handOthers[0] ?? null
  const translateAgain = async () => {
    if (!againFrom) return
    stopTimer(); touched.current = true
    const mine = ++seq.current
    setBusy('translate'); setMsg(null)
    try {
      const got = await translateInto(againFrom, [lang])
      if (mine !== seq.current) return
      if (!got[lang]) throw new Error('failed')
      const na = new Set(autoRef.current); na.add(lang)
      apply({ ...pairsRef.current, [lang]: got[lang]! }, na)
      onDraft?.(lang, got[lang]!)
      const ok = await write()
      setBusy(''); setMsg(ok ? { ok: true, text: t('saved') } : { ok: false, text: t('saveFailed') })
    } catch {
      if (mine !== seq.current) return
      setBusy(''); setMsg({ ok: false, text: t('translateFailed') })
    }
  }

  const custom = OWN_TEXT_LOCALES.some((l) => pairs[l].body !== null || pairs[l].subject !== null)

  if (!canEdit) {
    return (
      <div data-testid={`gm-settings-${messageKey}`} style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
        {switchable && <p style={helper}>{row?.auto_send === false ? t('readOff') : t('readOn')}</p>}
        <p style={helper}>{cur.body !== null ? t('readCustom') : t('readDefault')}</p>
      </div>
    )
  }

  const tag: 'auto' | 'hand' | 'original' | null = cur.body === null ? null : auto.has(lang) ? 'auto' : againFrom ? 'hand' : 'original'
  return (
    <div data-testid={`gm-settings-${messageKey}`} data-editor="template" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', borderTop: '1px solid rgb(var(--border))', paddingTop: 'var(--space-3)' }}>
      {switchable && (
        <label style={{ display: 'flex', gap: 'var(--space-2)', alignItems: 'flex-start', cursor: 'pointer' }}>
          <input type="checkbox" data-testid={`gm-auto-${messageKey}`} checked={autoSend} onChange={(e) => onSwitch(e.target.checked)} style={{ marginTop: '3px' }} />
          <span>
            <span style={{ fontWeight: 600, color: 'rgb(var(--text))' }}>{t('autoSend')}</span>
            <span style={{ display: 'block', ...helper }}>{autoSend ? t('onNote') : t(`off.${messageKey}`)}</span>
          </span>
        </label>
      )}
      <div style={{ fontWeight: 600, color: 'rgb(var(--text))', fontSize: '14px' }}>{t('whole', { lang: lang.toUpperCase() })}</div>
      <p style={helper} data-testid={`gm-how-${messageKey}`}>{t('howWhole')}</p>
      {!defaults ? <p style={helper}>{t('loadingText')}</p> : (
        <>
          <label htmlFor={`gm-subject-${messageKey}`} style={{ ...helper, color: 'rgb(var(--text))' }}>{t('subjectLabel')}</label>
          <input id={`gm-subject-${messageKey}`} data-testid={`gm-subject-input-${messageKey}`} className="input" maxLength={SUBJECT_MAX}
            value={subjectStore} onChange={(e) => change({ subject: e.target.value })} />
          <label htmlFor={`gm-whole-${messageKey}`} style={{ ...helper, color: 'rgb(var(--text))' }}>{t('bodyLabel')}</label>
          <textarea id={`gm-whole-${messageKey}`} data-testid={`gm-whole-${messageKey}`} className="input" rows={14} maxLength={BODY_MAX + 200}
            value={toDisplay(bodyStore)} onChange={(e) => change({ body: toStore(e.target.value) })} style={{ resize: 'vertical', lineHeight: 1.5 }} />
          <p style={helper}>
            {t('wholeHelp', { count: bodyStore.length, max: BODY_MAX })}{' '}
            {TEMPLATE_FIELDS[messageKey].map((p) => `{${p}}`).join(' ')}
          </p>
          {broken && (
            <div role="alert" data-testid={`gm-blocks-${messageKey}`} style={{ display: 'flex', flexDirection: 'column', gap: '6px', padding: 'var(--space-2)', borderRadius: '8px', background: 'rgb(var(--danger) / 0.08)' }}>
              {problems.missing.map((b) => (
                <div key={b} style={{ display: 'flex', gap: 'var(--space-2)', alignItems: 'center', flexWrap: 'wrap' }}>
                  <span style={{ fontSize: '13px', color: 'rgb(var(--danger))' }}>{t('blockMissing', { block: label(b) })}</span>
                  <button {...hint(tHint('gmPutBack'))} type="button" className="btn btn-secondary" data-testid={`gm-putback-${messageKey}-${b}`} onClick={() => putBack(b)} style={{ padding: '4px 10px', fontSize: '13px' }}>
                    {t('putBack')}
                  </button>
                </div>
              ))}
              {problems.doubled.map((b) => <span key={b} style={{ fontSize: '13px', color: 'rgb(var(--danger))' }}>{t('blockDoubled', { block: label(b) })}</span>)}
            </div>
          )}
        </>
      )}
      <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', alignItems: 'center', minHeight: '24px' }}>
        {tag && <span style={helper} data-testid={`gm-tag-${messageKey}`} data-tag={tag}>{t(`tag.${tag}`)}</span>}
        {tag === 'hand' && againFrom && (
          <button {...hint(tHint('gmTranslateAgainWhole'))} type="button" className="btn btn-secondary" data-testid={`gm-again-${messageKey}`} disabled={busy !== ''} onClick={translateAgain} style={{ padding: '4px 10px', fontSize: '13px' }}>
            {t('translateAgain', { lang: againFrom.toUpperCase() })}
          </button>
        )}
        {busy !== '' && <span role="status" data-testid={`gm-busy-${messageKey}`} style={helper}>{busy === 'save' ? t('saving') : t('translating')}</span>}
        {busy === '' && msg && <span role="status" data-testid={`gm-msg-${messageKey}`} style={{ fontSize: '13px', color: msg.ok ? 'rgb(var(--success))' : 'rgb(var(--danger))' }}>{msg.text}</span>}
        {custom && (
          <button {...hint(tHint('gmReset'))} type="button" className="btn btn-secondary" data-testid={`gm-reset-${messageKey}`} disabled={busy !== ''} onClick={reset} style={{ padding: '4px 10px', fontSize: '13px', marginLeft: 'auto' }}>
            {confirmReset ? t('resetConfirm') : t('reset')}
          </button>
        )}
      </div>
    </div>
  )
}
