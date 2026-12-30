'use client'

import { useEffect, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { OWN_TEXT_LOCALES, OWN_TEXT_MAX, OWN_TEXT_PLACEHOLDERS, SWITCHABLE, type EmailKey } from '@/lib/guestMessages/settings'
import { hint } from '@/lib/ui/hint'

// Guest messages page, part 2 (migration 203): one e-mail's "Send automatically" switch and the
// company's own text in each guest language. Managers edit (RLS lets only them write); other
// staff see the settings. Saved per e-mail as one row of guest_message_settings.
// 2026-12-22 (migration 211): no Save button. The text shows in the e-mail as it is typed
// (onDraft), saves itself 1.5 s after typing stops, and is then translated into the other
// languages, except a language changed by hand (auto_langs lists the translated ones).

type Lang = typeof OWN_TEXT_LOCALES[number]
export type SettingRow = { message_key: string; auto_send: boolean; auto_langs?: string[] | null } & Partial<Record<`text_${Lang}`, string | null>>
type Texts = Record<Lang, string>

const helper: React.CSSProperties = { margin: 0, color: 'rgb(var(--muted))', fontSize: '13px' }
const SAVE_AFTER_MS = 1500

export default function GuestMessageEditor({ companyId, messageKey, lang, canEdit, row, onSaved, onDraft }: {
  companyId: string; messageKey: EmailKey; lang: Lang; canEdit: boolean
  row: SettingRow | null; onSaved: (row: SettingRow) => void
  /** The own text in a language as it is now (typed or translated), for the live e-mail. */
  onDraft?: (lang: Lang, text: string) => void
}) {
  const t = useTranslations('guestMessages.edit')
  const tHint = useTranslations('hints')
  const switchable = SWITCHABLE.includes(messageKey)
  const fromRow = (r: SettingRow | null): Texts => Object.fromEntries(OWN_TEXT_LOCALES.map((l) => [l, r?.[`text_${l}`] ?? ''])) as Texts
  const autoFromRow = (r: SettingRow | null) => new Set<Lang>((r?.auto_langs ?? []).filter((l): l is Lang => (OWN_TEXT_LOCALES as readonly string[]).includes(l)))
  const [autoSend, setAutoSend] = useState(row?.auto_send !== false)
  const [texts, setTexts] = useState<Texts>(() => fromRow(row))
  const [auto, setAuto] = useState<Set<Lang>>(() => autoFromRow(row))
  const [busy, setBusy] = useState<'' | 'save' | 'translate'>('')
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  // Latest values for the timed save (state in a timer callback would be old).
  const textsRef = useRef(texts); const autoRef = useRef(auto); const autoSendRef = useRef(autoSend)
  const touched = useRef(false)
  const seq = useRef(0)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingSrc = useRef<Lang | null>(null)
  const persistRef = useRef<(src: Lang, translate: boolean) => Promise<void>>(async () => {})

  // The row arrives after the page loads; once the manager has typed, their text wins.
  useEffect(() => {
    if (touched.current) return
    const tx = fromRow(row); const au = autoFromRow(row)
    setAutoSend(row?.auto_send !== false); autoSendRef.current = row?.auto_send !== false
    setTexts(tx); textsRef.current = tx; setAuto(au); autoRef.current = au
  }, [row])

  // A pending save still happens when the e-mail is closed.
  useEffect(() => () => {
    if (timer.current && pendingSrc.current) { clearTimeout(timer.current); void persistRef.current(pendingSrc.current, true) }
  }, [])

  const apply = (tx: Texts, au: Set<Lang>) => {
    textsRef.current = tx; autoRef.current = au
    setTexts(tx); setAuto(au)
  }

  const write = async () => {
    const clean = (s: string) => (s.trim() ? s.trim().slice(0, OWN_TEXT_MAX) : null)
    const tx = textsRef.current
    const next: SettingRow = {
      message_key: messageKey, auto_send: switchable ? autoSendRef.current : true,
      auto_langs: OWN_TEXT_LOCALES.filter((l) => autoRef.current.has(l) && tx[l].trim()),
      ...Object.fromEntries(OWN_TEXT_LOCALES.map((l) => [`text_${l}`, clean(tx[l])])),
    }
    const { error } = await createClient().from('guest_message_settings')
      .upsert({ company_id: companyId, ...next, updated_at: new Date().toISOString() }, { onConflict: 'company_id,message_key' })
    if (!error) onSaved(next)
    return !error
  }

  const translateInto = async (src: Lang, targets: Lang[]) => {
    const r = await fetch('/api/staff/translate', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source: src, targets, texts: [textsRef.current[src].trim()] }),
    })
    const body = await r.json().catch(() => null) as { translations?: Record<string, string[]> } | null
    if (!r.ok || !body?.translations) throw new Error('failed')
    return Object.fromEntries(targets.map((l) => [l, String(body.translations![l]?.[0] ?? '').slice(0, OWN_TEXT_MAX)])) as Partial<Texts>
  }

  /** Save; after a change in `src`, translate into the languages not changed by hand. */
  const persist = async (src: Lang, translate: boolean) => {
    timer.current = null; pendingSrc.current = null
    const mine = ++seq.current
    setBusy('save'); setMsg(null)
    if (translate && !textsRef.current[src].trim()) {
      // Cleared: the translations of it go too; languages changed by hand stay.
      const tx = { ...textsRef.current }
      for (const l of autoRef.current) { tx[l] = ''; onDraft?.(l, '') }
      apply(tx, new Set())
    }
    if (!(await write())) { if (mine === seq.current) { setBusy(''); setMsg({ ok: false, text: t('saveFailed') }) } return }
    const targets = translate && textsRef.current[src].trim()
      ? OWN_TEXT_LOCALES.filter((l) => l !== src && (!textsRef.current[l].trim() || autoRef.current.has(l))) : []
    if (!targets.length) { if (mine === seq.current) { setBusy(''); setMsg({ ok: true, text: t('saved') }) } return }
    setBusy('translate')
    try {
      const got = await translateInto(src, targets)
      if (mine !== seq.current) return // typed again meanwhile: that save translates
      const done = targets.filter((l) => got[l]?.trim())
      const tx = { ...textsRef.current }; const au = new Set(autoRef.current)
      for (const l of done) { tx[l] = got[l]!; au.add(l); onDraft?.(l, got[l]!) }
      apply(tx, au)
      const ok = await write()
      if (mine !== seq.current) return
      setBusy('')
      setMsg(ok ? { ok: true, text: t('savedTranslated', { langs: done.map((l) => l.toUpperCase()).join(', ') }) } : { ok: false, text: t('saveFailed') })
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

  const onType = (value: string) => {
    touched.current = true
    const au = new Set(autoRef.current); au.delete(lang) // changed by hand: kept from now on
    apply({ ...textsRef.current, [lang]: value }, au)
    onDraft?.(lang, value)
    setMsg(null)
    schedule(lang)
  }

  const onSwitch = (on: boolean) => {
    touched.current = true
    autoSendRef.current = on; setAutoSend(on)
    const src = pendingSrc.current
    if (timer.current && src) { clearTimeout(timer.current); void persist(src, true) } else void persist(lang, false)
  }

  // "Translate again": this language goes back to a translation of one written by hand.
  const others = OWN_TEXT_LOCALES.filter((l) => l !== lang && texts[l].trim())
  const handOthers = others.filter((l) => !auto.has(l))
  const againFrom: Lang | null = handOthers.includes('sk') ? 'sk' : handOthers[0] ?? null
  const translateAgain = async () => {
    if (!againFrom) return
    touched.current = true
    const mine = ++seq.current
    setBusy('translate'); setMsg(null)
    try {
      const got = await translateInto(againFrom, [lang])
      if (mine !== seq.current) return
      if (!got[lang]?.trim()) throw new Error('failed')
      const au = new Set(autoRef.current); au.add(lang)
      apply({ ...textsRef.current, [lang]: got[lang]! }, au)
      onDraft?.(lang, got[lang]!)
      const ok = await write()
      setBusy(''); setMsg(ok ? { ok: true, text: t('saved') } : { ok: false, text: t('saveFailed') })
    } catch {
      if (mine !== seq.current) return
      setBusy(''); setMsg({ ok: false, text: t('translateFailed') })
    }
  }

  if (!canEdit) {
    const own = (row?.[`text_${lang}`] ?? '').trim()
    return (
      <div data-testid={`gm-settings-${messageKey}`} style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
        {switchable && <p style={helper}>{row?.auto_send === false ? t('readOff') : t('readOn')}</p>}
        <p style={helper}>{own ? t('readOwn', { text: own }) : t('readNoOwn')}</p>
      </div>
    )
  }

  const has = texts[lang].trim() !== ''
  // Auto-translated; written by hand while others are translations of it (the original); or
  // written by hand next to another hand-written language (can be translated again from it).
  const tag: 'auto' | 'original' | 'hand' | null = !has || !others.length ? null : auto.has(lang) ? 'auto' : againFrom ? 'hand' : 'original'
  return (
    <div data-testid={`gm-settings-${messageKey}`} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', borderTop: '1px solid rgb(var(--border))', paddingTop: 'var(--space-3)' }}>
      {switchable && (
        <label style={{ display: 'flex', gap: 'var(--space-2)', alignItems: 'flex-start', cursor: 'pointer' }}>
          <input type="checkbox" data-testid={`gm-auto-${messageKey}`} checked={autoSend} onChange={(e) => onSwitch(e.target.checked)} style={{ marginTop: '3px' }} />
          <span>
            <span style={{ fontWeight: 600, color: 'rgb(var(--text))' }}>{t('autoSend')}</span>
            <span style={{ display: 'block', ...helper }}>{autoSend ? t('onNote') : t(`off.${messageKey}`)}</span>
          </span>
        </label>
      )}
      <label htmlFor={`gm-own-${messageKey}`} style={{ fontWeight: 600, color: 'rgb(var(--text))', fontSize: '14px' }}>
        {t('own', { lang: lang.toUpperCase() })}
      </label>
      <p style={helper} data-testid={`gm-how-${messageKey}`}>{t('how')}</p>
      <textarea id={`gm-own-${messageKey}`} data-testid={`gm-own-${messageKey}`} className="input" rows={3} maxLength={OWN_TEXT_MAX}
        value={texts[lang]} onChange={(e) => onType(e.target.value)} style={{ resize: 'vertical' }} />
      <p style={helper}>
        {t('ownHelp', { count: texts[lang].length, max: OWN_TEXT_MAX })}{' '}
        {OWN_TEXT_PLACEHOLDERS.map((p) => `{${p}}`).join(' ')}
      </p>
      <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', alignItems: 'center', minHeight: '24px' }}>
        {tag && <span style={helper} data-testid={`gm-tag-${messageKey}`} data-tag={tag}>{t(`tag.${tag}`)}</span>}
        {tag === 'hand' && againFrom && (
          <button {...hint(tHint('gmTranslateAgainOwn'))} type="button" className="btn btn-secondary" data-testid={`gm-again-${messageKey}`} disabled={busy !== ''} onClick={translateAgain} style={{ padding: '4px 10px', fontSize: '13px' }}>
            {t('translateAgain', { lang: againFrom.toUpperCase() })}
          </button>
        )}
        {busy !== '' && <span role="status" data-testid={`gm-busy-${messageKey}`} style={helper}>{busy === 'save' ? t('saving') : t('translating')}</span>}
        {busy === '' && msg && <span role="status" data-testid={`gm-msg-${messageKey}`} style={{ fontSize: '13px', color: msg.ok ? 'rgb(var(--success))' : 'rgb(var(--danger))' }}>{msg.text}</span>}
      </div>
    </div>
  )
}
