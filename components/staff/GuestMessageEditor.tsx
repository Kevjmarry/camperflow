'use client'

import { useEffect, useState } from 'react'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { OWN_TEXT_LOCALES, OWN_TEXT_MAX, OWN_TEXT_PLACEHOLDERS, SWITCHABLE, type EmailKey } from '@/lib/guestMessages/settings'

// Guest messages page, part 2 (migration 203): one e-mail's "Send automatically" switch and the
// company's own text in each guest language. Managers edit (RLS lets only them write); other
// staff see the settings. Saved per e-mail as one row of guest_message_settings.

export type SettingRow = { message_key: string; auto_send: boolean } & Partial<Record<`text_${typeof OWN_TEXT_LOCALES[number]}`, string | null>>
type Texts = Record<typeof OWN_TEXT_LOCALES[number], string>

const helper: React.CSSProperties = { margin: 0, color: 'rgb(var(--muted))', fontSize: '13px' }

export default function GuestMessageEditor({ companyId, messageKey, lang, canEdit, row, onSaved }: {
  companyId: string; messageKey: EmailKey; lang: typeof OWN_TEXT_LOCALES[number]; canEdit: boolean
  row: SettingRow | null; onSaved: (row: SettingRow) => void
}) {
  const t = useTranslations('guestMessages.edit')
  const switchable = SWITCHABLE.includes(messageKey)
  const fromRow = (r: SettingRow | null): Texts => Object.fromEntries(OWN_TEXT_LOCALES.map((l) => [l, r?.[`text_${l}`] ?? ''])) as Texts
  const [autoSend, setAutoSend] = useState(row?.auto_send !== false)
  const [texts, setTexts] = useState<Texts>(() => fromRow(row))
  const [busy, setBusy] = useState<'' | 'save' | 'translate'>('')
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => { setAutoSend(row?.auto_send !== false); setTexts(fromRow(row)) }, [row])

  const save = async () => {
    setBusy('save'); setMsg(null)
    const clean = (s: string) => (s.trim() ? s.trim().slice(0, OWN_TEXT_MAX) : null)
    const next: SettingRow = {
      message_key: messageKey, auto_send: switchable ? autoSend : true,
      ...Object.fromEntries(OWN_TEXT_LOCALES.map((l) => [`text_${l}`, clean(texts[l])])),
    }
    const { error } = await createClient().from('guest_message_settings')
      .upsert({ company_id: companyId, ...next, updated_at: new Date().toISOString() }, { onConflict: 'company_id,message_key' })
    setBusy('')
    if (error) { setMsg({ ok: false, text: t('saveFailed') }); return }
    setMsg({ ok: true, text: t('saved') })
    onSaved(next)
  }

  const translate = async () => {
    const src = texts.sk.trim()
    if (!src) return
    setBusy('translate'); setMsg(null)
    try {
      const targets = OWN_TEXT_LOCALES.filter((l) => l !== 'sk')
      const r = await fetch('/api/staff/translate', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source: 'sk', targets, texts: [src] }),
      })
      const body = await r.json().catch(() => null) as { translations?: Record<string, string[]> } | null
      if (!r.ok || !body?.translations) throw new Error('failed')
      setTexts((p) => ({ ...p, ...Object.fromEntries(targets.map((l) => [l, (body.translations![l]?.[0] ?? p[l]).slice(0, OWN_TEXT_MAX)])) }))
      setMsg({ ok: true, text: t('translated') })
    } catch {
      setMsg({ ok: false, text: t('translateFailed') })
    }
    setBusy('')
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

  return (
    <div data-testid={`gm-settings-${messageKey}`} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', borderTop: '1px solid rgb(var(--border))', paddingTop: 'var(--space-3)' }}>
      {switchable && (
        <label style={{ display: 'flex', gap: 'var(--space-2)', alignItems: 'flex-start', cursor: 'pointer' }}>
          <input type="checkbox" data-testid={`gm-auto-${messageKey}`} checked={autoSend} onChange={(e) => setAutoSend(e.target.checked)} style={{ marginTop: '3px' }} />
          <span>
            <span style={{ fontWeight: 600, color: 'rgb(var(--text))' }}>{t('autoSend')}</span>
            <span style={{ display: 'block', ...helper }}>{autoSend ? t('onNote') : t(`off.${messageKey}`)}</span>
          </span>
        </label>
      )}
      <label htmlFor={`gm-own-${messageKey}`} style={{ fontWeight: 600, color: 'rgb(var(--text))', fontSize: '14px' }}>
        {t('own', { lang: lang.toUpperCase() })}
      </label>
      <textarea id={`gm-own-${messageKey}`} data-testid={`gm-own-${messageKey}`} className="input" rows={3} maxLength={OWN_TEXT_MAX}
        value={texts[lang]} onChange={(e) => setTexts((p) => ({ ...p, [lang]: e.target.value }))} style={{ resize: 'vertical' }} />
      <p style={helper}>
        {t('ownHelp', { count: texts[lang].length, max: OWN_TEXT_MAX })}{' '}
        {OWN_TEXT_PLACEHOLDERS.map((p) => `{${p}}`).join(' ')}
      </p>
      <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', alignItems: 'center' }}>
        <button type="button" className="btn btn-primary" data-testid={`gm-save-${messageKey}`} disabled={busy !== ''} onClick={save} style={{ padding: '6px 14px', fontSize: '13px' }}>
          {busy === 'save' ? t('saving') : t('save')}
        </button>
        {lang === 'sk' && texts.sk.trim() && (
          <button type="button" className="btn btn-secondary" data-testid={`gm-translate-${messageKey}`} disabled={busy !== ''} onClick={translate} style={{ padding: '6px 14px', fontSize: '13px' }}>
            {busy === 'translate' ? t('translating') : t('translate')}
          </button>
        )}
        {msg && <span role="status" data-testid={`gm-msg-${messageKey}`} style={{ fontSize: '13px', color: msg.ok ? 'rgb(var(--success))' : 'rgb(var(--danger))' }}>{msg.text}</span>}
      </div>
    </div>
  )
}
