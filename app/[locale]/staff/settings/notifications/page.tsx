'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useParams, useRouter } from 'next/navigation'
import { useTranslations } from 'next-intl'
import PageContainer from '@/components/PageContainer'
import BackLink from '@/components/staff/BackLink'
import { createClient } from '@/lib/supabase/client'
import { useTheme } from '@/contexts/ThemeContext'
import { useConfirm } from '@/components/ui/useConfirm'
import {
  AUDIENCES, DEFAULT_AUDIENCE, GUEST_NOTIFICATION_TYPES, NOTIFICATION_GROUPS, NOTIFICATION_GROUP_KEYS, NOTIFICATION_TYPES,
  type Audience, type NotificationGroup, type NotificationType,
} from '@/lib/notifications/types'
import { currentSubscription, disablePush, enablePush, pushSupport, type PushSupport } from '@/lib/notifications/pushClient'

// Push notifications PR 1: "My notifications".
//   This device:  turn push on/off for this browser or phone, send a test.
//   Me:           mute single types, quiet hours (company time zone).
//   Company:      admins/managers switch each type on/off and choose who gets it.
//   Guests (PR 4): admins/managers switch each guest push on/off (guests opt in per device).
// Settings audit (2026-12-23): the types sit in folded topic groups, the company part is one table
// per group, and one Save bar saves everything that changed. The guest pickup e-mail moved to
// Guest messages.

type CompanyRow = { enabled: boolean; audience: Audience[] }
type Prefs = { muted: string[]; quietOn: boolean; quietStart: string; quietEnd: string }

const helper: React.CSSProperties = { margin: 0, color: 'rgb(var(--muted))', fontSize: '14px' }
const card: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', padding: 'var(--space-4)', border: '1px solid rgb(var(--border))', borderRadius: '12px' }
const row: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 'var(--space-2)', flexWrap: 'wrap' }
const checkRow: React.CSSProperties = { display: 'flex', alignItems: 'flex-start', gap: 'var(--space-2)' }
const summaryStyle: React.CSSProperties = { cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 'var(--space-2)', minHeight: 44, fontWeight: 600 }
const cell: React.CSSProperties = { padding: '6px 2px', textAlign: 'center', borderTop: '1px solid rgb(var(--border))' }

const prefsKey = (p: Prefs) => JSON.stringify({ ...p, muted: [...p.muted].sort(), quietStart: p.quietOn ? p.quietStart : '', quietEnd: p.quietOn ? p.quietEnd : '' })
const rowsKey = (r: Record<string, CompanyRow>) => JSON.stringify(NOTIFICATION_TYPES.map((x) => [x, r[x]?.enabled ?? true, [...(r[x]?.audience ?? [])].sort()]))
const guestKey = (g: Record<string, boolean>) => JSON.stringify(GUEST_NOTIFICATION_TYPES.map((x) => g[x] ?? true))

export default function NotificationSettingsPage() {
  const t = useTranslations('staffNotifications')
  const params = useParams()
  const locale = (params.locale as string) || 'en'
  const router = useRouter()
  const supabase = useMemo(() => createClient(), [])
  const { company } = useTheme()
  const companyId = company?.id
  const [confirmDialog, askConfirm] = useConfirm()

  const [profileId, setProfileId] = useState<string | null>(null)
  const [isAdmin, setIsAdmin] = useState(false)
  const [support, setSupport] = useState<PushSupport>('unsupported')
  const [deviceOn, setDeviceOn] = useState(false)
  const [deviceMsg, setDeviceMsg] = useState('')
  const [busy, setBusy] = useState(false)

  const [prefs, setPrefs] = useState<Prefs>({ muted: [], quietOn: false, quietStart: '22:00', quietEnd: '07:00' })
  const [companyRows, setCompanyRows] = useState<Record<string, CompanyRow>>({})
  const [guestOn, setGuestOn] = useState<Record<string, boolean>>({})
  // What is saved in the database, to tell what changed.
  const [base, setBase] = useState<{ prefs: string; rows: string; guest: string } | null>(null)
  const [saving, setSaving] = useState(false)
  const [savedMsg, setSavedMsg] = useState(false)
  const [error, setError] = useState('')
  const [loaded, setLoaded] = useState(false)
  // Open groups: "my:bookings", "company:payments", …
  const [open, setOpen] = useState<Set<string>>(new Set())
  const skipLeaveWarning = useRef(false)

  useEffect(() => {
    Promise.resolve()
      .then(() => { setSupport(pushSupport()); return currentSubscription() })
      .then((s) => setDeviceOn(!!s))
      .catch(() => setDeviceOn(false))
  }, [])

  const load = useCallback(async () => {
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) { router.replace(`/${locale}/staff/login`); return }
    if (!companyId) return
    const { data: profile } = await supabase
      .from('staff_profiles').select('profile_id, role, can_manage')
      .eq('auth_user_id', user.id).eq('company_id', companyId).maybeSingle()
    if (!profile) return
    setProfileId(profile.profile_id)
    setIsAdmin(profile.role === 'admin' || profile.can_manage === true)

    const [prefsRes, companyRes] = await Promise.all([
      supabase.from('staff_notification_prefs').select('muted_types, quiet_start, quiet_end')
        .eq('company_id', companyId).eq('profile_id', profile.profile_id).maybeSingle(),
      supabase.from('company_notification_settings').select('notification_type, enabled, audience')
        .eq('company_id', companyId),
    ])
    if (prefsRes.error || companyRes.error) setError((prefsRes.error ?? companyRes.error)!.message)
    const p = prefsRes.data
    const nextPrefs: Prefs = {
      muted: p?.muted_types ?? [],
      quietOn: !!p?.quiet_start,
      quietStart: p?.quiet_start ? String(p.quiet_start).slice(0, 5) : '22:00',
      quietEnd: p?.quiet_end ? String(p.quiet_end).slice(0, 5) : '07:00',
    }

    const rows: Record<string, CompanyRow> = {}
    for (const type of NOTIFICATION_TYPES) {
      const r = (companyRes.data ?? []).find((x) => x.notification_type === type)
      rows[type] = r ? { enabled: r.enabled, audience: r.audience as Audience[] } : { enabled: true, audience: [...DEFAULT_AUDIENCE[type]] }
    }
    const guest: Record<string, boolean> = {}
    for (const type of GUEST_NOTIFICATION_TYPES) {
      const r = (companyRes.data ?? []).find((x) => x.notification_type === type)
      guest[type] = r ? r.enabled : true
    }
    setPrefs(nextPrefs)
    setCompanyRows(rows)
    setGuestOn(guest)
    setBase({ prefs: prefsKey(nextPrefs), rows: rowsKey(rows), guest: guestKey(guest) })
    setLoaded(true)
  }, [supabase, router, locale, companyId])

  useEffect(() => { void Promise.resolve().then(load) }, [load])

  const prefsDirty = !!base && prefsKey(prefs) !== base.prefs
  const companyDirty = !!base && isAdmin && rowsKey(companyRows) !== base.rows
  const guestDirty = !!base && isAdmin && guestKey(guestOn) !== base.guest
  const dirty = prefsDirty || companyDirty || guestDirty

  // Unsaved changes: warn before a reload, and before leaving through an in-app link.
  useEffect(() => {
    if (!dirty) return
    const warn = (e: BeforeUnloadEvent) => { if (skipLeaveWarning.current) return; e.preventDefault(); e.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])
  useEffect(() => {
    if (!dirty) return
    const onClick = (e: MouseEvent) => {
      if (skipLeaveWarning.current || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
      const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null
      if (!a || a.target === '_blank' || a.hasAttribute('download')) return
      const url = new URL(a.href, window.location.href)
      if (url.origin !== window.location.origin || url.pathname === window.location.pathname) return
      e.preventDefault(); e.stopPropagation()
      const to = url.pathname + url.search + url.hash
      void askConfirm(t('leaveConfirm')).then((ok) => { if (ok) { skipLeaveWarning.current = true; router.push(to) } })
    }
    document.addEventListener('click', onClick, true)
    return () => document.removeEventListener('click', onClick, true)
  }, [dirty, t, askConfirm, router])

  async function turnOn() {
    setBusy(true); setDeviceMsg('')
    const res = await enablePush(supabase, locale).catch(() => 'error' as const)
    setBusy(false)
    if (res === 'ok') { setDeviceOn(true); setDeviceMsg(t('device.enabled')) }
    else setDeviceMsg(res === 'denied' ? t('device.denied') : t('device.error'))
  }

  async function turnOff() {
    if (!company?.id) return
    setBusy(true); setDeviceMsg('')
    await disablePush(supabase, company.id).catch(() => undefined)
    setBusy(false); setDeviceOn(false); setDeviceMsg(t('device.disabled'))
  }

  async function sendTest() {
    setBusy(true); setDeviceMsg('')
    const res = await fetch('/api/push/test', { method: 'POST' }).catch(() => null)
    const body = res ? await res.json().catch(() => ({})) : {}
    setBusy(false)
    setDeviceMsg(res?.ok && body.ok ? t('device.testSent') : body.error === 'no_devices' ? t('device.noDevices') : t('device.testFailed'))
  }

  // One Save: writes only the parts that changed (my settings, company settings, guest pushes).
  async function saveAll() {
    if (!company?.id || !profileId || !base) return
    setSaving(true); setSavedMsg(false); setError('')
    const now = new Date().toISOString()
    const next = { ...base }
    let failed = ''
    if (prefsDirty) {
      const { error: e } = await supabase.from('staff_notification_prefs').upsert({
        profile_id: profileId,
        company_id: company.id,
        muted_types: prefs.muted,
        quiet_start: prefs.quietOn ? prefs.quietStart : null,
        quiet_end: prefs.quietOn ? prefs.quietEnd : null,
        updated_at: now,
      }, { onConflict: 'profile_id' })
      if (e) failed = e.message; else next.prefs = prefsKey(prefs)
    }
    if (!failed && companyDirty) {
      const rows = NOTIFICATION_TYPES.map((type) => ({
        company_id: company.id,
        notification_type: type,
        enabled: companyRows[type]?.enabled ?? true,
        audience: companyRows[type]?.audience ?? DEFAULT_AUDIENCE[type],
        updated_at: now,
      }))
      const { error: e } = await supabase.from('company_notification_settings').upsert(rows, { onConflict: 'company_id,notification_type' })
      if (e) failed = e.message; else next.rows = rowsKey(companyRows)
    }
    if (!failed && guestDirty) {
      const rows = GUEST_NOTIFICATION_TYPES.map((type) => ({
        company_id: company.id,
        notification_type: type,
        enabled: guestOn[type] ?? true,
        audience: [] as string[],
        updated_at: now,
      }))
      const { error: e } = await supabase.from('company_notification_settings').upsert(rows, { onConflict: 'company_id,notification_type' })
      if (e) failed = e.message; else next.guest = guestKey(guestOn)
    }
    setBase(next)
    setSaving(false)
    if (failed) setError(failed); else setSavedMsg(true)
  }

  const toggleMuted = (type: NotificationType, on: boolean) =>
    setPrefs((p) => ({ ...p, muted: on ? p.muted.filter((x) => x !== type) : [...p.muted.filter((x) => x !== type), type] }))

  const setCompany = (type: NotificationType, patch: Partial<CompanyRow>) =>
    setCompanyRows((r) => ({ ...r, [type]: { ...(r[type] ?? { enabled: true, audience: [] }), ...patch } }))

  const toggleAudience = (type: NotificationType, aud: Audience, on: boolean) => {
    const cur = companyRows[type]?.audience ?? []
    setCompany(type, { audience: on ? [...cur.filter((a) => a !== aud), aud] : cur.filter((a) => a !== aud) })
  }

  const allKeys = [
    ...NOTIFICATION_GROUP_KEYS.map((g) => `my:${g}`),
    ...(isAdmin ? NOTIFICATION_GROUP_KEYS.map((g) => `company:${g}`) : []),
  ]
  const allOpen = allKeys.every((k) => open.has(k))
  const setGroupOpen = (key: string, on: boolean) =>
    setOpen((s) => { const n = new Set(s); if (on) n.add(key); else n.delete(key); return n })

  function groupBlock(part: 'my' | 'company', g: NotificationGroup, body: React.ReactNode, onCount: number) {
    const key = `${part}:${g}`
    const types = NOTIFICATION_GROUPS[g]
    return (
      <details key={key} id={`notifications-${part}-${g}`} data-testid={`notif-group-${part}-${g}`} open={open.has(key)}
        onToggle={(e) => { const on = (e.currentTarget as HTMLDetailsElement).open; if (on !== open.has(key)) setGroupOpen(key, on) }}
        style={{ borderTop: '1px solid rgb(var(--border))', paddingTop: 'var(--space-1)' }}>
        <summary style={summaryStyle}>
          <span>{t(`groups.${g}`)}</span>
          <span data-testid={`notif-count-${part}-${g}`} style={{ ...helper, fontWeight: 400 }}>{t('countOn', { on: onCount, total: types.length })}</span>
        </summary>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', padding: 'var(--space-2) 0 var(--space-3)' }}>{body}</div>
      </details>
    )
  }

  return (
    <PageContainer maxWidth="800px">
      {confirmDialog}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
        <div><BackLink href={`/${locale}/staff`}>{t('back')}</BackLink></div>
        <div className="surface page-surface">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 'var(--space-3)', flexWrap: 'wrap' }}>
              <div style={{ minWidth: 0, flex: '1 1 300px' }}>
                <h1 style={{ fontSize: '28px', color: 'rgb(var(--text))', margin: 0 }}>{t('title')}</h1>
                <p style={helper}>{t('subtitle')}</p>
              </div>
              {loaded && (
                <button type="button" className="btn btn-secondary" data-testid="notif-expand-all"
                  onClick={() => setOpen(allOpen ? new Set() : new Set(allKeys))}>
                  {allOpen ? t('closeAll') : t('openAll')}
                </button>
              )}
            </div>
            {error && <p role="alert" style={{ margin: 0, color: 'rgb(var(--danger))' }}>{error}</p>}

            {/* This device */}
            <section id="notifications-device" style={card} data-testid="push-device">
              <h2 style={{ margin: 0, fontSize: '18px' }}>{t('device.title')}</h2>
              <p data-testid="push-device-status" data-status={support === 'supported' ? (deviceOn ? 'on' : 'off') : support} style={helper}>
                {support === 'supported' ? (deviceOn ? t('device.on') : t('device.off')) : t(`device.${support}`)}
              </p>
              {support === 'supported' && (
                <div style={row}>
                  {deviceOn ? (
                    <>
                      <button type="button" className="btn btn-secondary" data-testid="push-disable" disabled={busy} onClick={turnOff}>{t('device.turnOff')}</button>
                      <button type="button" className="btn btn-secondary" data-testid="push-test" disabled={busy} onClick={sendTest}>{t('device.test')}</button>
                    </>
                  ) : (
                    <button type="button" className="btn btn-primary" data-testid="push-enable" disabled={busy} onClick={turnOn}>{t('device.turnOn')}</button>
                  )}
                </div>
              )}
              {deviceMsg && <p role="status" data-testid="push-device-msg" style={{ margin: 0 }}>{deviceMsg}</p>}
            </section>

            {/* Me */}
            <section id="notifications-my" style={card} data-testid="push-prefs" data-loaded={loaded ? 'true' : 'false'}>
              <h2 style={{ margin: 0, fontSize: '18px' }}>{t('prefs.title')}</h2>
              <p style={helper}>{t('prefs.help')}</p>
              {!loaded ? <p style={helper}>…</p> : (<>
              <div>
                {NOTIFICATION_GROUP_KEYS.map((g) => groupBlock('my', g, NOTIFICATION_GROUPS[g].map((type) => (
                  <label key={type} style={checkRow}>
                    <input type="checkbox" data-testid={`pref-type-${type}`} checked={!prefs.muted.includes(type)} onChange={(e) => toggleMuted(type, e.target.checked)} />
                    <span>
                      <strong>{t(`types.${type}.name`)}</strong>
                      <span style={{ ...helper, display: 'block' }}>{t(`types.${type}.description`)}</span>
                    </span>
                  </label>
                )), NOTIFICATION_GROUPS[g].filter((x) => !prefs.muted.includes(x)).length))}
              </div>
              <div id="notifications-quiet" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', borderTop: '1px solid rgb(var(--border))', paddingTop: 'var(--space-3)' }}>
                <label style={checkRow}>
                  <input type="checkbox" data-testid="pref-quiet" checked={prefs.quietOn} onChange={(e) => setPrefs((p) => ({ ...p, quietOn: e.target.checked }))} />
                  <span>{t('prefs.quiet')}</span>
                </label>
                {prefs.quietOn && (
                  <div style={row}>
                    <label style={row}>{t('prefs.from')}
                      <input type="time" className="input" data-testid="pref-quiet-start" value={prefs.quietStart} onChange={(e) => setPrefs((p) => ({ ...p, quietStart: e.target.value }))} />
                    </label>
                    <label style={row}>{t('prefs.to')}
                      <input type="time" className="input" data-testid="pref-quiet-end" value={prefs.quietEnd} onChange={(e) => setPrefs((p) => ({ ...p, quietEnd: e.target.value }))} />
                    </label>
                  </div>
                )}
                <p style={helper}>{t('prefs.quietHelp')}</p>
              </div>
              </>)}
            </section>

            {/* Company and guest notification settings: managers only (staff can't change them). */}
            {loaded && isAdmin && (<>
            <section id="notifications-company" style={card} data-testid="push-company" data-loaded={loaded ? 'true' : 'false'}>
              <h2 style={{ margin: 0, fontSize: '18px' }}>{t('company.title')}</h2>
              <p style={helper}>{t('company.help')}</p>
              <div>
                {NOTIFICATION_GROUP_KEYS.map((g) => groupBlock('company', g, (
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '14px', tableLayout: 'fixed' }}>
                    <thead>
                      <tr>
                        <th style={{ textAlign: 'left', fontWeight: 600, padding: '4px 2px' }}>{t('company.type')}</th>
                        <th style={{ width: 44, fontSize: '13px', fontWeight: 600 }}>{t('company.on')}</th>
                        {AUDIENCES.map((aud) => (
                          <th key={aud} title={t(`audiences.${aud}`)} style={{ width: 48, fontSize: '13px', fontWeight: 400, color: 'rgb(var(--muted))', overflowWrap: 'anywhere' }}>{t(`audiencesShort.${aud}`)}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {NOTIFICATION_GROUPS[g].map((type) => {
                        const r = companyRows[type]
                        const on = r?.enabled ?? true
                        const name = t(`types.${type}.name`)
                        return (
                          <tr key={type}>
                            <td style={{ ...cell, textAlign: 'left', overflowWrap: 'anywhere' }}>{name}</td>
                            <td style={cell}>
                              <input type="checkbox" aria-label={`${name}: ${t('company.on')}`} data-testid={`company-type-${type}`} checked={on}
                                onChange={(e) => setCompany(type, { enabled: e.target.checked })} />
                            </td>
                            {AUDIENCES.map((aud) => (
                              <td key={aud} style={cell}>
                                <input type="checkbox" aria-label={`${name}: ${t(`audiences.${aud}`)}`} data-testid={`company-audience-${type}-${aud}`} disabled={!on}
                                  checked={r?.audience.includes(aud) ?? false} onChange={(e) => toggleAudience(type, aud, e.target.checked)} />
                              </td>
                            ))}
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                ), NOTIFICATION_GROUPS[g].filter((x) => companyRows[x]?.enabled ?? true).length))}
              </div>
            </section>

            {/* Guests */}
            <section id="notifications-guest" style={card} data-testid="push-guest" data-loaded={loaded ? 'true' : 'false'}>
              <h2 style={{ margin: 0, fontSize: '18px' }}>{t('guest.title')}</h2>
              <p style={helper}>{t('guest.help')}</p>
              {GUEST_NOTIFICATION_TYPES.map((type) => (
                <label key={type} style={checkRow}>
                  <input type="checkbox" data-testid={`guest-type-${type}`} checked={guestOn[type] ?? true}
                    onChange={(e) => setGuestOn((g) => ({ ...g, [type]: e.target.checked }))} />
                  <span>
                    <strong>{t(`guestTypes.${type}.name`)}</strong>
                    <span style={{ ...helper, display: 'block' }}>{t(`guestTypes.${type}.description`)}</span>
                  </span>
                </label>
              ))}
              <p style={helper} data-testid="notif-guest-messages-link">
                {t('guest.emailsElsewhere')}{' '}
                <a href={`/${locale}/staff/settings/messages#pickup-email`} style={{ color: 'rgb(var(--brand))' }}>{t('guest.emailsLink')}</a>
              </p>
            </section>
            </>)}

            {/* One Save for the whole page */}
            {loaded && (
              <div className="notif-save-bar" data-testid="notif-save-bar" data-dirty={dirty ? 'true' : 'false'}
                style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 'var(--space-3)', padding: 'var(--space-3) 0',
                  position: 'sticky', zIndex: 5, background: 'rgb(var(--surface))', borderTop: dirty ? '2px solid rgb(var(--brand))' : '1px solid rgb(var(--border))' }}>
                <button type="button" className="btn btn-primary" data-testid="notif-save" disabled={!dirty || saving} onClick={saveAll}>
                  {saving ? '…' : t('save')}
                </button>
                {dirty && <span data-testid="notif-unsaved" style={{ fontSize: '14px', fontWeight: 600, color: 'rgb(var(--brand))' }}>{t('unsaved')}</span>}
                {!dirty && savedMsg && <span role="status" data-testid="notif-saved" style={{ color: 'rgb(var(--success))' }}>{t('saved')}</span>}
                <style>{`.notif-save-bar { bottom: 0; } @media (max-width: 767px) { .notif-save-bar { bottom: calc(60px + env(safe-area-inset-bottom)); } }`}</style>
              </div>
            )}
          </div>
        </div>
      </div>
    </PageContainer>
  )
}
