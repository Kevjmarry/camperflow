'use client'

import { useEffect, useState } from 'react'
import { useParams } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { hint } from '@/lib/ui/hint'
import PageContainer from '@/components/PageContainer'
import BackLink from '@/components/staff/BackLink'
import GuestMessageEditor, { type SettingRow } from '@/components/staff/GuestMessageEditor'
import GuestMessageTemplateEditor from '@/components/staff/GuestMessageTemplateEditor'
import { isTemplateKey, renderBody, renderSubject, type BlockValues, type TemplateKey, type TemplateValues } from '@/lib/guestMessages/templates'
import { createClient } from '@/lib/supabase/client'
import { useTheme } from '@/contexts/ThemeContext'
import { withOwnText, type EmailKey, type OwnTextValues } from '@/lib/guestMessages/settings'
import { GUEST_MESSAGES, GUEST_MESSAGE_LOCALES, isGuestMessageLocale, type GuestMessageChannel, type GuestMessageKey, type GuestMessageLocale } from '@/lib/guestMessages/catalog'
import { greetingName } from '@/lib/customers/names'
import PickupReminderEmail from '@/components/staff/settings/PickupReminderEmail'
import EmailSenderSettings from '@/components/staff/company/EmailSenderSettings'
import { GuestPushSwitch, ReviewMessageSettings, WhatsAppReminderSettings, pushTypeOf, useMessageSettings } from '@/components/staff/guestMessages/MessageSettings'
import { SWITCHABLE } from '@/lib/guestMessages/settings'

// Guest messages page (Kevin, 2026-12-21): everything a guest gets from CamperFlow, by channel,
// each with a preview in any guest language. The preview comes from the same code that sends the
// message (/api/staff/guest-messages/preview), filled with a sample booking of the company's van.
// One home (settings audit, 2026-12-23): each message's card also holds its on/off switch and
// timing (pickup e-mail, WhatsApp to-dos, review message, guest pushes), with a status chip on the
// folded row; #msg-<key> opens a card.

type Preview = {
  subject: string | null; text: string; own?: boolean; missing?: string | null; baseText?: string; ownValues?: OwnTextValues
  template?: { key: TemplateKey; defaultSubject: string; defaultBody: string; values: TemplateValues; blocks: BlockValues }
}

const helper: React.CSSProperties = { margin: 0, color: 'rgb(var(--muted))', fontSize: '14px' }
const CHANNELS: GuestMessageChannel[] = ['email', 'whatsapp', 'push']

export default function GuestMessagesPage() {
  const t = useTranslations('guestMessages')
  const th = useTranslations('hints')
  const params = useParams()
  const locale = (params.locale as string) || 'en'
  const [lang, setLang] = useState<GuestMessageLocale>(isGuestMessageLocale(locale) ? locale : 'en')
  const [open, setOpen] = useState<GuestMessageKey | null>(null)
  const [previews, setPreviews] = useState<Record<string, Preview | 'loading' | 'failed'>>({})
  // Part 2 (203): the company's switches and own texts; managers edit them.
  const { company } = useTheme()
  const companyId = company?.id ?? null
  const [rows, setRows] = useState<Record<string, SettingRow>>({})
  const [canEdit, setCanEdit] = useState(false)
  useEffect(() => {
    if (!companyId) return
    const supabase = createClient()
    void (async () => {
      const { data: { user } } = await supabase.auth.getUser()
      const [{ data: profile }, { data }] = await Promise.all([
        user ? supabase.from('staff_profiles').select('role, can_manage').eq('auth_user_id', user.id).eq('company_id', companyId).maybeSingle() : Promise.resolve({ data: null }),
        supabase.from('guest_message_settings').select('*').eq('company_id', companyId),
      ])
      setCanEdit(profile?.role === 'admin' || profile?.can_manage === true)
      setRows(Object.fromEntries((data ?? []).map((r) => [r.message_key as string, r as SettingRow])))
    })()
  }, [companyId])
  const { settings: ms, reload: reloadMs } = useMessageSettings(companyId)
  // A saved switch or text: refresh the chips and this message's preview.
  const onSettingsSaved = (key: GuestMessageKey) => {
    void reloadMs()
    setPreviews((p) => Object.fromEntries(Object.entries(p).filter(([id]) => !id.startsWith(`${key}:`))))
    setTimeout(() => void load(key, lang, true), 0)
  }
  type Chip = 'on' | 'off' | 'button' | 'addon'
  const chipOf = (key: GuestMessageKey, ch: GuestMessageChannel): Chip | null => {
    if (ch === 'email') {
      if ((SWITCHABLE as readonly string[]).includes(key)) return rows[key]?.auto_send === false ? 'off' : 'on'
      if (key === 'pickup_reminder') return ms ? (ms.pickup_reminder_email ? 'on' : 'off') : null
      return 'button'
    }
    if (!ms) return null
    if (key === 'wa_pre_arrival') return ms.pre_arrival_reminders_enabled ? 'on' : 'off'
    if (key === 'wa_return_prep') return ms.return_prep_reminders_enabled ? 'on' : 'off'
    if (key === 'wa_review_request') return !ms.reviewAddon ? 'addon' : ms.review_request_reminders_enabled ? 'on' : 'off'
    return ms.push[pushTypeOf(key)] ? 'on' : 'off'
  }
  const onSaved = (row: SettingRow) => {
    setRows((p) => ({ ...p, [row.message_key]: row }))
    // Back to CamperFlow's text: load it again (an older own paragraph in it may be gone).
    const r = row as Record<string, unknown>
    if (isTemplateKey(row.message_key) && GUEST_MESSAGE_LOCALES.every((l) => !r[`body_${l}`] && !r[`subject_${l}`])) {
      const key = row.message_key as GuestMessageKey
      setPreviews((p) => Object.fromEntries(Object.entries(p).filter(([id]) => !id.startsWith(`${key}:`))))
      setTimeout(() => void load(key, lang, true), 0)
    }
  }
  // 2026-12-22: the own text as typed or translated, per e-mail and language, shown in the
  // e-mail straight away (the preview's baseText + the same withOwnText the real send uses).
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  // Whole-e-mail editor (211): subject and text as being written (null = CamperFlow's text).
  const [whole, setWhole] = useState<Record<string, { subject: string | null; body: string | null }>>({})
  const shown = (key: string, l: string, pv: Preview) => {
    const w = whole[`${key}:${l}`]
    if (w && pv.template) return renderBody(pv.template.key, w.body ?? pv.template.defaultBody,
      { ...pv.template.values, greeting_name: greetingName(l, pv.template.values.customer_name) }, pv.template.blocks) // 216
    const draft = drafts[`${key}:${l}`]
    return draft !== undefined && pv.baseText !== undefined ? withOwnText({ text: pv.baseText }, draft, pv.ownValues).text : pv.text
  }
  const shownSubject = (key: string, l: string, pv: Preview) => {
    const w = whole[`${key}:${l}`]
    return w && pv.template ? renderSubject(w.subject ?? pv.template.defaultSubject, pv.template.values) : pv.subject
  }

  const load = async (key: GuestMessageKey, l: GuestMessageLocale, force = false) => {
    const id = `${key}:${l}`
    if (!force && previews[id] && previews[id] !== 'failed') return
    setPreviews((p) => ({ ...p, [id]: 'loading' }))
    try {
      const r = await fetch(`/api/staff/guest-messages/preview?key=${key}&locale=${l}`, { cache: 'no-store' })
      const body = await r.json().catch(() => null)
      setPreviews((p) => ({ ...p, [id]: r.ok && body ? (body as Preview) : 'failed' }))
    } catch {
      setPreviews((p) => ({ ...p, [id]: 'failed' }))
    }
  }

  // #msg-<key> (search, links) opens that card.
  useEffect(() => {
    const pick = () => {
      const id = decodeURIComponent(window.location.hash.slice(1))
      const key = id.startsWith('msg-') ? id.slice(4) : ''
      if (GUEST_MESSAGES.some((m) => m.key === key)) setOpen(key as GuestMessageKey)
    }
    pick()
    window.addEventListener('hashchange', pick)
    return () => window.removeEventListener('hashchange', pick)
  }, [])
  useEffect(() => { if (open) void load(open, lang) }, [open]) // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = (key: GuestMessageKey) => {
    if (open === key) { setOpen(null); return }
    setOpen(key)
    void load(key, lang)
  }
  const switchLang = (l: GuestMessageLocale) => {
    setLang(l)
    if (open) void load(open, l)
  }


  return (
    <PageContainer maxWidth="1400px">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
        <div><BackLink href={`/${locale}/staff/company`}>{t('back')}</BackLink></div>
        <div className="surface page-surface">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
            <div>
              <h1 style={{ fontSize: '28px', color: 'rgb(var(--text))', margin: 0 }}>{t('title')}</h1>
              <p style={helper}>{t('subtitle')}</p>
            </div>

            <div role="group" aria-label={t('language')} data-testid="gm-langs" style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', alignItems: 'center' }}>
              <span style={{ fontSize: '14px', color: 'rgb(var(--muted))' }}>{t('language')}:</span>
              {GUEST_MESSAGE_LOCALES.map((l) => (
                <button key={l} type="button" data-testid={`gm-lang-${l}`} aria-pressed={lang === l} onClick={() => switchLang(l)}
                  className={lang === l ? 'btn btn-primary' : 'btn btn-secondary'} style={{ padding: '4px 12px', fontSize: '13px' }}>
                  {l.toUpperCase()}
                </button>
              ))}
            </div>

            {/* Who the guest e-mails come from (217; moved here from Company, 2026-12-23): saves on its own */}
            {companyId && canEdit && <EmailSenderSettings isAdmin={canEdit} />}

            {CHANNELS.map((ch) => (
              <section key={ch} id={`messages-${ch}`} data-testid={`gm-group-${ch}`} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
                <h2 style={{ fontSize: '20px', margin: 0, color: 'rgb(var(--text))' }}>{t(`groups.${ch}.title`)}</h2>
                <p style={helper}>{t(`groups.${ch}.help`)}</p>
                <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
                  {GUEST_MESSAGES.filter((m) => m.channel === ch).map((m) => {
                    const isOpen = open === m.key
                    const pv = previews[`${m.key}:${lang}`]
                    return (
                      <li key={m.key} id={`msg-${m.key}`} data-testid={`gm-row-${m.key}`} style={{ border: '1px solid rgb(var(--border))', borderRadius: '10px', padding: 'var(--space-3)' }}>
                        <div style={{ display: 'flex', gap: 'var(--space-3)', alignItems: 'flex-start', justifyContent: 'space-between', flexWrap: 'wrap' }}>
                          <div style={{ minWidth: 0, flex: '1 1 260px' }}>
                            <div style={{ fontWeight: 600, color: 'rgb(var(--text))' }}>{t(`items.${m.key}.title`)}</div>
                            <div style={{ fontSize: '13px', color: 'rgb(var(--muted))' }}>{t(`items.${m.key}.when`)}</div>
                            {(() => {
                              const chip = chipOf(m.key, ch)
                              if (!chip) return null
                              const on = chip === 'on'
                              return (
                                <span data-testid={`gm-chip-${m.key}`} data-chip={chip} style={{
                                  display: 'inline-block', marginTop: 4, fontSize: '12px', fontWeight: 600, padding: '1px 8px', borderRadius: 999,
                                  background: on ? 'rgb(var(--success) / 0.12)' : 'rgb(var(--muted) / 0.12)',
                                  color: on ? 'rgb(var(--success))' : 'rgb(var(--muted))',
                                }}>{t(`cards.chip.${chip}`)}</span>
                              )
                            })()}
                          </div>
                          <button type="button" className="btn btn-secondary" data-testid={`gm-preview-${m.key}`} {...hint(th('stGmPreview'))} aria-expanded={isOpen}
                            onClick={() => toggle(m.key)} style={{ padding: '4px 12px', fontSize: '13px' }}>
                            {isOpen ? t('hide') : t('preview')}
                          </button>
                        </div>
                        {isOpen && (
                          <div data-testid={`gm-body-${m.key}`} style={{ marginTop: 'var(--space-3)', display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
                            {pv === 'loading' || pv === undefined ? <p style={helper}>{t('loading')}</p>
                              : pv === 'failed' ? <p role="alert" style={{ margin: 0, color: 'rgb(var(--danger))' }}>{t('failed')}</p>
                              : pv.missing === 'review_text' ? (
                                <p style={helper} data-testid="gm-missing">{t('missingReview')}</p>
                              ) : (
                                <>
                                  {pv.subject && (
                                    <div style={{ fontSize: '14px' }}>
                                      <span style={{ color: 'rgb(var(--muted))' }}>{ch === 'push' ? t('pushTitle') : t('subject')}: </span>
                                      <strong data-testid="gm-subject">{shownSubject(m.key, lang, pv)}</strong>
                                    </div>
                                  )}
                                  <pre data-testid="gm-text" style={{
                                    margin: 0, padding: 'var(--space-3)', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontFamily: 'inherit', fontSize: '14px',
                                    lineHeight: 1.5, background: 'rgb(var(--muted) / 0.06)', borderRadius: '8px', color: 'rgb(var(--text))',
                                  }}>{shown(m.key, lang, pv)}</pre>
                                  {ch === 'email' && pv.subject && rows[m.key]?.auto_send === false && (
                                    <p style={{ ...helper, color: 'rgb(var(--danger))' }} data-testid="gm-off-badge">{t('offBadge')}</p>
                                  )}
                                  {ch === 'whatsapp' && (
                                    <p style={helper} data-testid="gm-wa-note">{pv.own ? t('waOwn') : t('waReady')}</p>
                                  )}
                                </>
                              )}
                            {/* The message's own switch and timing (one home, 2026-12-23) */}
                            {m.key === 'pickup_reminder' && companyId && canEdit && (
                              <PickupReminderEmail companyId={companyId} onSaved={() => void reloadMs()} />
                            )}
                            {companyId && ms && (m.key === 'wa_pre_arrival' || m.key === 'wa_return_prep') && (
                              <WhatsAppReminderSettings kind={m.key === 'wa_pre_arrival' ? 'pre_arrival' : 'return_prep'} companyId={companyId}
                                canEdit={canEdit} settings={ms} onSaved={() => onSettingsSaved(m.key)} />
                            )}
                            {companyId && ms && m.key === 'wa_review_request' && (
                              <ReviewMessageSettings companyId={companyId} canEdit={canEdit} settings={ms} onSaved={() => onSettingsSaved(m.key)} />
                            )}
                            {companyId && ms && ch === 'push' && (
                              <GuestPushSwitch type={pushTypeOf(m.key)} companyId={companyId} canEdit={canEdit} settings={ms} onSaved={() => void reloadMs()} />
                            )}
                            {ch === 'email' && companyId && isTemplateKey(m.key) && (
                              <GuestMessageTemplateEditor companyId={companyId} messageKey={m.key} lang={lang} canEdit={canEdit}
                                row={rows[m.key] ?? null} onSaved={onSaved}
                                defaults={pv && pv !== 'loading' && pv !== 'failed' && pv.template ? pv.template : null}
                                onDraft={(l, pair) => setWhole((p) => ({ ...p, [`${m.key}:${l}`]: pair }))} />
                            )}
                            {ch === 'email' && companyId && !isTemplateKey(m.key) && (
                              <GuestMessageEditor companyId={companyId} messageKey={m.key as EmailKey} lang={lang} canEdit={canEdit}
                                row={rows[m.key] ?? null} onSaved={onSaved}
                                onDraft={(l, text) => setDrafts((p) => ({ ...p, [`${m.key}:${l}`]: text }))} />
                            )}
                          </div>
                        )}
                      </li>
                    )
                  })}
                </ul>
              </section>
            ))}
            <p style={helper}>{t('sampleNote')}</p>
          </div>
        </div>
      </div>
    </PageContainer>
  )
}
