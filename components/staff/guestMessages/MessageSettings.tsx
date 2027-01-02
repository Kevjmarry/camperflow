'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useParams } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { hint } from '@/lib/ui/hint'
import { createClient } from '@/lib/supabase/client'
import ReminderMessageEditor from '@/components/staff/company/ReminderMessageEditor'
import { GUEST_NOTIFICATION_TYPES, type GuestNotificationType } from '@/lib/notifications/types'

// One home for guest messages (settings audit, 2026-12-23): the switches, timing and texts that
// used to sit on Company → Reminders (WhatsApp before pickup / before return), Add-ons (review
// message and Google link) and Notifications (guest pushes) are set in each message's card on the
// Guest messages page. Same columns as before; no database change.

export type MsgSettings = {
  pre_arrival_reminders_enabled: boolean
  pre_arrival_days_before_pickup: number
  pre_arrival_whatsapp_template: string
  return_prep_reminders_enabled: boolean
  return_prep_days_before_return: number
  return_prep_whatsapp_template: string
  review_request_reminders_enabled: boolean
  review_request_whatsapp_template: string
  google_review_url: string
  pickup_reminder_email: boolean
  push: Record<GuestNotificationType, boolean>
  reviewAddon: boolean
}

/** The guest push type behind a push message key (push_pickup_tomorrow → guest_pickup_tomorrow). */
export const pushTypeOf = (key: string) => key.replace(/^push_/, 'guest_') as GuestNotificationType

export function useMessageSettings(companyId: string | null) {
  const supabase = useMemo(() => createClient(), [])
  const [settings, setSettings] = useState<MsgSettings | null>(null)
  const reload = useCallback(async () => {
    if (!companyId) return
    const [{ data: s }, { data: n }, { data: a }] = await Promise.all([
      supabase.from('company_settings').select('pre_arrival_reminders_enabled, pre_arrival_days_before_pickup, pre_arrival_whatsapp_template, return_prep_reminders_enabled, return_prep_days_before_return, return_prep_whatsapp_template, review_request_reminders_enabled, review_request_whatsapp_template, google_review_url, pickup_reminder_email')
        .eq('id', companyId).maybeSingle(),
      supabase.from('company_notification_settings').select('notification_type, enabled').eq('company_id', companyId)
        .in('notification_type', GUEST_NOTIFICATION_TYPES as unknown as string[]),
      supabase.from('company_addons').select('enabled, trial_ends_at').eq('company_id', companyId).eq('addon_key', 'review_funnel').maybeSingle(),
    ])
    const push = Object.fromEntries(GUEST_NOTIFICATION_TYPES.map((x) => [x, (n ?? []).find((r) => r.notification_type === x)?.enabled ?? true])) as Record<GuestNotificationType, boolean>
    const trialOver = a?.trial_ends_at != null && new Date(a.trial_ends_at).getTime() <= Date.now()
    setSettings({
      pre_arrival_reminders_enabled: s?.pre_arrival_reminders_enabled ?? true,
      pre_arrival_days_before_pickup: s?.pre_arrival_days_before_pickup ?? 3,
      pre_arrival_whatsapp_template: s?.pre_arrival_whatsapp_template ?? '',
      return_prep_reminders_enabled: s?.return_prep_reminders_enabled ?? true,
      return_prep_days_before_return: s?.return_prep_days_before_return ?? 3,
      return_prep_whatsapp_template: s?.return_prep_whatsapp_template ?? '',
      review_request_reminders_enabled: s?.review_request_reminders_enabled ?? true,
      review_request_whatsapp_template: s?.review_request_whatsapp_template ?? '',
      google_review_url: s?.google_review_url ?? '',
      pickup_reminder_email: s?.pickup_reminder_email === true,
      push,
      reviewAddon: a?.enabled === true && !trialOver,
    })
  }, [supabase, companyId])
  useEffect(() => { void Promise.resolve().then(reload) }, [reload])
  return { settings, reload }
}

const helper: React.CSSProperties = { margin: 0, color: 'rgb(var(--muted))', fontSize: '14px' }
const box: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', padding: 'var(--space-3)', border: '1px solid rgb(var(--border))', borderRadius: '8px' }
const checkRow: React.CSSProperties = { display: 'flex', alignItems: 'flex-start', gap: 'var(--space-2)', fontSize: '14px' }

function SaveRow({ id, busy, msg, onSave, disabled }: { id: string; busy: boolean; msg: '' | 'saved' | 'error'; onSave: () => void; disabled?: boolean }) {
  const t = useTranslations('guestMessages.cards')
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
      <button type="button" className="btn btn-primary" data-testid={`${id}-save`} disabled={busy || disabled} onClick={onSave}>{t('save')}</button>
      {msg === 'saved' && <span role="status" data-testid={`${id}-saved`} style={{ color: 'rgb(var(--success))', fontSize: 14 }}>{t('saved')}</span>}
      {msg === 'error' && <span role="alert" style={{ color: 'rgb(var(--danger))', fontSize: 14 }}>{t('failed')}</span>}
    </div>
  )
}

/** WhatsApp before pickup / before return: the Operations to-do switch, how many days before, the text. */
export function WhatsAppReminderSettings({ kind, companyId, canEdit, settings, onSaved }: {
  kind: 'pre_arrival' | 'return_prep'; companyId: string; canEdit: boolean; settings: MsgSettings; onSaved: () => void
}) {
  const t = useTranslations('staffCompany.reminders')
  const supabase = useMemo(() => createClient(), [])
  const daysCol = kind === 'pre_arrival' ? 'pre_arrival_days_before_pickup' : 'return_prep_days_before_return'
  const [on, setOn] = useState(settings[`${kind}_reminders_enabled`])
  const [days, setDays] = useState(String(settings[daysCol]))
  const [text, setText] = useState(settings[`${kind}_whatsapp_template`])
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<'' | 'saved' | 'error'>('')
  const id = `wa-${kind}`
  const k = kind === 'pre_arrival' ? 'preArrival' : 'returnPrep'
  const daysOk = /^\d{1,2}$/.test(days.trim())

  async function save() {
    if (!daysOk) return
    setBusy(true); setMsg('')
    const { data, error } = await supabase.from('company_settings').update({
      [`${kind}_reminders_enabled`]: on, [daysCol]: parseInt(days, 10), [`${kind}_whatsapp_template`]: text.trim() || null,
    }).eq('id', companyId).select('id')
    setBusy(false)
    setMsg(error || !data?.length ? 'error' : 'saved')
    if (!error && data?.length) onSaved()
  }

  return (
    <div style={box} data-testid={`${id}-settings`}>
      <label style={checkRow}>
        <input type="checkbox" data-testid={`${id}-on`} checked={on} disabled={!canEdit} onChange={(e) => { setOn(e.target.checked); setMsg('') }} />
        <span><strong>{t(`${k}.label`)}</strong><span style={{ ...helper, display: 'block' }}>{t(`${k}.helper`)}</span></span>
      </label>
      <div>
        <label htmlFor={`${id}-days`} className="label">{t(`${k}.windowLabel`)}</label>
        <input id={`${id}-days`} data-testid={`${id}-days`} type="number" min={0} max={60} step={1} className="input" value={days}
          disabled={!canEdit || !on} onChange={(e) => { setDays(e.target.value); setMsg('') }} style={{ width: '100%', maxWidth: 160 }} />
        <p className="helper-text" style={{ marginTop: 'var(--space-1)' }}>{t(`${k}.windowHelper`)}</p>
      </div>
      <ReminderMessageEditor id={`${kind}_template`} kind={kind} label={t(`${k}.templateLabel`)} value={text}
        onChange={(v) => { setText(v); setMsg('') }} disabled={!canEdit} />
      {canEdit && <SaveRow id={id} busy={busy} msg={msg} onSave={save} disabled={!daysOk} />}
    </div>
  )
}

/** Review message after the return (Reviews add-on): the Operations to-do switch, the text and the Google link. */
export function ReviewMessageSettings({ companyId, canEdit, settings, onSaved }: {
  companyId: string; canEdit: boolean; settings: MsgSettings; onSaved: () => void
}) {
  const t = useTranslations('staffCompany.reminders.reviewRequest')
  const th = useTranslations('hints')
  const tc = useTranslations('guestMessages.cards')
  const { locale } = useParams<{ locale: string }>()
  const supabase = useMemo(() => createClient(), [])
  const [on, setOn] = useState(settings.review_request_reminders_enabled)
  const [text, setText] = useState(settings.review_request_whatsapp_template)
  const [url, setUrl] = useState(settings.google_review_url)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<'' | 'saved' | 'error'>('')
  const addon = settings.reviewAddon
  const editable = canEdit && addon

  async function save() {
    setBusy(true); setMsg('')
    const { data, error } = await supabase.from('company_settings').update({
      review_request_reminders_enabled: on, review_request_whatsapp_template: text.trim() || null, google_review_url: url.trim() || null,
    }).eq('id', companyId).select('id')
    setBusy(false)
    setMsg(error || !data?.length ? 'error' : 'saved')
    if (!error && data?.length) onSaved()
  }

  return (
    <div style={{ ...box, opacity: addon ? 1 : 0.6 }} data-testid="wa-review-settings" data-addon={addon ? 'on' : 'off'}>
      {!addon && (
        <p style={{ ...helper, fontStyle: 'italic' }} data-testid="wa-review-addon-off">
          {tc('addonOff')} <a href={`/${locale}/staff/settings/billing#your-plan-addons`} {...hint(th('stPlanAddonsLink'))} style={{ color: 'rgb(var(--brand))' }}>{tc('addonLink')}</a>
        </p>
      )}
      <label style={checkRow}>
        <input type="checkbox" data-testid="wa-review-on" checked={on} disabled={!editable} onChange={(e) => { setOn(e.target.checked); setMsg('') }} />
        <span><strong>{tc('reviewLabel')}</strong><span style={{ ...helper, display: 'block' }}>{tc('reviewHelp')}</span></span>
      </label>
      <div>
        <label htmlFor="review_request_template" className="label">{t('templateLabel')}</label>
        <textarea id="review_request_template" data-testid="wa-review-text" className="input" rows={4} placeholder={t('templatePlaceholder')}
          value={text} disabled={!editable} onChange={(e) => { setText(e.target.value); setMsg('') }}
          style={{ width: '100%', resize: 'vertical', fontFamily: 'inherit' }} />
        <p className="helper-text" style={{ marginTop: 'var(--space-1)' }}>{t('templateHelper')}</p>
      </div>
      <div>
        <label htmlFor="google_review_url" className="label">{t('googleReviewUrlLabel')}</label>
        <input id="google_review_url" data-testid="wa-review-url" type="url" className="input" placeholder={t('googleReviewUrlPlaceholder')}
          value={url} disabled={!editable} onChange={(e) => { setUrl(e.target.value); setMsg('') }} style={{ width: '100%' }} />
        <p className="helper-text" style={{ marginTop: 'var(--space-1)' }}>{t('googleReviewUrlHelper')}</p>
        {!url.trim() && addon && (
          <p style={{ marginTop: 'var(--space-2)', fontSize: 13, color: 'rgb(161 98 7)', background: 'rgb(254 243 199)', border: '1px solid rgb(253 230 138)', borderRadius: 'var(--radius)', padding: 'var(--space-2) var(--space-3)' }}>
            {t('noReviewUrlWarning')}
          </p>
        )}
      </div>
      {addon && (
        <a href={`/${locale}/guest/feedback?preview=1`} target="_blank" rel="noopener noreferrer" className="btn btn-secondary" {...hint(th('stReviewPreview'))}
          style={{ alignSelf: 'flex-start', fontSize: 13 }}>{t('previewFeedbackPage')}</a>
      )}
      {canEdit && <SaveRow id="wa-review" busy={busy} msg={msg} onSave={save} disabled={!addon} />}
    </div>
  )
}

/** A guest push: the company's on/off switch (guests still opt in on their own phone). Saves on change. */
export function GuestPushSwitch({ type, companyId, canEdit, settings, onSaved }: {
  type: GuestNotificationType; companyId: string; canEdit: boolean; settings: MsgSettings; onSaved: () => void
}) {
  const t = useTranslations('guestMessages.cards')
  const supabase = useMemo(() => createClient(), [])
  const [on, setOn] = useState(settings.push[type])
  const [msg, setMsg] = useState<'' | 'saved' | 'error'>('')

  async function change(next: boolean) {
    setOn(next); setMsg('')
    const { error } = await supabase.from('company_notification_settings').upsert({
      company_id: companyId, notification_type: type, enabled: next, audience: [] as string[], updated_at: new Date().toISOString(),
    }, { onConflict: 'company_id,notification_type' })
    if (error) { setOn(!next); setMsg('error') } else { setMsg('saved'); onSaved() }
  }

  return (
    <div style={box}>
      <label style={checkRow}>
        <input type="checkbox" data-testid={`guest-type-${type}`} checked={on} disabled={!canEdit} onChange={(e) => void change(e.target.checked)} />
        <span><strong>{t('pushLabel')}</strong><span style={{ ...helper, display: 'block' }}>{t('pushHelp')}</span></span>
      </label>
      {msg === 'saved' && <span role="status" data-testid={`guest-push-saved-${type}`} style={{ color: 'rgb(var(--success))', fontSize: 14 }}>{t('saved')}</span>}
      {msg === 'error' && <span role="alert" style={{ color: 'rgb(var(--danger))', fontSize: 14 }}>{t('failed')}</span>}
    </div>
  )
}
