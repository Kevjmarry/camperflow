'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useParams, useRouter } from 'next/navigation'
import { useTranslations } from 'next-intl'
import PageContainer from '@/components/PageContainer'
import BackLink from '@/components/staff/BackLink'
import { createClient } from '@/lib/supabase/client'
import { useTheme } from '@/contexts/ThemeContext'
import { AUDIENCES, DEFAULT_AUDIENCE, GUEST_NOTIFICATION_TYPES, NOTIFICATION_TYPES, type Audience, type NotificationType } from '@/lib/notifications/types'
import { currentSubscription, disablePush, enablePush, pushSupport, type PushSupport } from '@/lib/notifications/pushClient'
import PickupReminderEmail from '@/components/staff/settings/PickupReminderEmail'

// Push notifications PR 1: "My notifications".
//   This device:  turn push on/off for this browser or phone, send a test.
//   Me:           mute single types, quiet hours (company time zone).
//   Company:      admins/managers switch each type on/off and choose who gets it.
//   Guests (PR 4): admins/managers switch each guest push on/off (guests opt in per device).

type CompanyRow = { enabled: boolean; audience: Audience[] }

const helper: React.CSSProperties = { margin: 0, color: 'rgb(var(--muted))', fontSize: '14px' }
const card: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', padding: 'var(--space-4)', border: '1px solid rgb(var(--border))', borderRadius: '12px' }
const row: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 'var(--space-2)', flexWrap: 'wrap' }
const checkRow: React.CSSProperties = { display: 'flex', alignItems: 'flex-start', gap: 'var(--space-2)' }

export default function NotificationSettingsPage() {
  const t = useTranslations('staffNotifications')
  const params = useParams()
  const locale = (params.locale as string) || 'en'
  const router = useRouter()
  const supabase = useMemo(() => createClient(), [])
  const { company } = useTheme()
  const companyId = company?.id

  const [profileId, setProfileId] = useState<string | null>(null)
  const [isAdmin, setIsAdmin] = useState(false)
  const [support, setSupport] = useState<PushSupport>('unsupported')
  const [deviceOn, setDeviceOn] = useState(false)
  const [deviceMsg, setDeviceMsg] = useState('')
  const [busy, setBusy] = useState(false)

  const [muted, setMuted] = useState<string[]>([])
  const [quietOn, setQuietOn] = useState(false)
  const [quietStart, setQuietStart] = useState('22:00')
  const [quietEnd, setQuietEnd] = useState('07:00')
  const [prefsMsg, setPrefsMsg] = useState('')

  const [companyRows, setCompanyRows] = useState<Record<string, CompanyRow>>({})
  const [companyMsg, setCompanyMsg] = useState('')
  const [guestOn, setGuestOn] = useState<Record<string, boolean>>({})
  const [guestMsg, setGuestMsg] = useState('')
  const [error, setError] = useState('')
  const [loaded, setLoaded] = useState(false)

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
    setMuted(p?.muted_types ?? [])
    setQuietOn(!!p?.quiet_start)
    if (p?.quiet_start) setQuietStart(String(p.quiet_start).slice(0, 5))
    if (p?.quiet_end) setQuietEnd(String(p.quiet_end).slice(0, 5))

    const rows: Record<string, CompanyRow> = {}
    for (const type of NOTIFICATION_TYPES) {
      const r = (companyRes.data ?? []).find((x) => x.notification_type === type)
      rows[type] = r ? { enabled: r.enabled, audience: r.audience as Audience[] } : { enabled: true, audience: [...DEFAULT_AUDIENCE[type]] }
    }
    setCompanyRows(rows)
    const guest: Record<string, boolean> = {}
    for (const type of GUEST_NOTIFICATION_TYPES) {
      const r = (companyRes.data ?? []).find((x) => x.notification_type === type)
      guest[type] = r ? r.enabled : true
    }
    setGuestOn(guest)
    setLoaded(true)
  }, [supabase, router, locale, companyId])

  useEffect(() => { void Promise.resolve().then(load) }, [load])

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

  async function savePrefs() {
    if (!company?.id || !profileId) return
    setPrefsMsg(''); setError('')
    const { error: e } = await supabase.from('staff_notification_prefs').upsert({
      profile_id: profileId,
      company_id: company.id,
      muted_types: muted,
      quiet_start: quietOn ? quietStart : null,
      quiet_end: quietOn ? quietEnd : null,
      updated_at: new Date().toISOString(),
    }, { onConflict: 'profile_id' })
    if (e) setError(e.message); else setPrefsMsg(t('saved'))
  }

  async function saveCompany() {
    if (!company?.id) return
    setCompanyMsg(''); setError('')
    const rows = NOTIFICATION_TYPES.map((type) => ({
      company_id: company.id,
      notification_type: type,
      enabled: companyRows[type]?.enabled ?? true,
      audience: companyRows[type]?.audience ?? DEFAULT_AUDIENCE[type],
      updated_at: new Date().toISOString(),
    }))
    const { error: e } = await supabase.from('company_notification_settings').upsert(rows, { onConflict: 'company_id,notification_type' })
    if (e) setError(e.message); else setCompanyMsg(t('saved'))
  }

  async function saveGuest() {
    if (!company?.id) return
    setGuestMsg(''); setError('')
    const rows = GUEST_NOTIFICATION_TYPES.map((type) => ({
      company_id: company.id,
      notification_type: type,
      enabled: guestOn[type] ?? true,
      audience: [] as string[],
      updated_at: new Date().toISOString(),
    }))
    const { error: e } = await supabase.from('company_notification_settings').upsert(rows, { onConflict: 'company_id,notification_type' })
    if (e) setError(e.message); else setGuestMsg(t('saved'))
  }

  const toggleMuted = (type: NotificationType, on: boolean) =>
    setMuted((m) => (on ? m.filter((x) => x !== type) : [...m.filter((x) => x !== type), type]))

  const setCompany = (type: NotificationType, patch: Partial<CompanyRow>) =>
    setCompanyRows((r) => ({ ...r, [type]: { ...(r[type] ?? { enabled: true, audience: [] }), ...patch } }))

  const toggleAudience = (type: NotificationType, aud: Audience, on: boolean) => {
    const cur = companyRows[type]?.audience ?? []
    setCompany(type, { audience: on ? [...cur.filter((a) => a !== aud), aud] : cur.filter((a) => a !== aud) })
  }

  return (
    <PageContainer maxWidth="800px">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
        <div><BackLink href={`/${locale}/staff`}>{t('back')}</BackLink></div>
        <div className="surface page-surface">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
            <div>
              <h1 style={{ fontSize: '28px', color: 'rgb(var(--text))', margin: 0 }}>{t('title')}</h1>
              <p style={helper}>{t('subtitle')}</p>
            </div>
            {error && <p role="alert" style={{ margin: 0, color: 'rgb(var(--danger))' }}>{error}</p>}

            {/* This device */}
            <section style={card} data-testid="push-device">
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
            <section style={card} data-testid="push-prefs" data-loaded={loaded ? 'true' : 'false'}>
              <h2 style={{ margin: 0, fontSize: '18px' }}>{t('prefs.title')}</h2>
              {!loaded ? <p style={helper}>…</p> : (<>
              {NOTIFICATION_TYPES.map((type) => (
                <label key={type} style={checkRow}>
                  <input type="checkbox" data-testid={`pref-type-${type}`} checked={!muted.includes(type)} onChange={(e) => toggleMuted(type, e.target.checked)} />
                  <span>
                    <strong>{t(`types.${type}.name`)}</strong>
                    <span style={{ ...helper, display: 'block' }}>{t(`types.${type}.description`)}</span>
                  </span>
                </label>
              ))}
              <label style={checkRow}>
                <input type="checkbox" data-testid="pref-quiet" checked={quietOn} onChange={(e) => setQuietOn(e.target.checked)} />
                <span>{t('prefs.quiet')}</span>
              </label>
              {quietOn && (
                <div style={row}>
                  <label style={row}>{t('prefs.from')}
                    <input type="time" className="input" data-testid="pref-quiet-start" value={quietStart} onChange={(e) => setQuietStart(e.target.value)} />
                  </label>
                  <label style={row}>{t('prefs.to')}
                    <input type="time" className="input" data-testid="pref-quiet-end" value={quietEnd} onChange={(e) => setQuietEnd(e.target.value)} />
                  </label>
                </div>
              )}
              <p style={helper}>{t('prefs.quietHelp')}</p>
              <div style={row}>
                <button type="button" className="btn btn-primary" data-testid="prefs-save" onClick={savePrefs}>{t('save')}</button>
                {prefsMsg && <span role="status" data-testid="prefs-saved" style={{ color: 'rgb(var(--success))' }}>{prefsMsg}</span>}
              </div>
              </>)}
            </section>

            {/* Company and guest notification settings: managers only (staff can't change them). */}
            {loaded && isAdmin && (<>
            {/* Company */}
            <section style={card} data-testid="push-company" data-loaded={loaded ? 'true' : 'false'}>
              <h2 style={{ margin: 0, fontSize: '18px' }}>{t('company.title')}</h2>
              <p style={helper}>{isAdmin ? t('company.help') : t('company.readOnly')}</p>
              {loaded && NOTIFICATION_TYPES.map((type) => {
                const r = companyRows[type]
                return (
                  <div key={type} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
                    <label style={row}>
                      <input type="checkbox" data-testid={`company-type-${type}`} disabled={!isAdmin} checked={r?.enabled ?? true}
                        onChange={(e) => setCompany(type, { enabled: e.target.checked })} />
                      <strong>{t(`types.${type}.name`)}</strong>
                    </label>
                    <div style={{ ...row, paddingLeft: 'var(--space-5)' }}>
                      <span style={helper}>{t('company.audience')}</span>
                      {AUDIENCES.map((aud) => (
                        <label key={aud} style={row}>
                          <input type="checkbox" data-testid={`company-audience-${type}-${aud}`} disabled={!isAdmin || !(r?.enabled ?? true)}
                            checked={r?.audience.includes(aud) ?? false} onChange={(e) => toggleAudience(type, aud, e.target.checked)} />
                          <span>{t(`audiences.${aud}`)}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                )
              })}
              {loaded && isAdmin && (
                <div style={row}>
                  <button type="button" className="btn btn-primary" data-testid="company-save" onClick={saveCompany}>{t('save')}</button>
                  {companyMsg && <span role="status" data-testid="company-saved" style={{ color: 'rgb(var(--success))' }}>{companyMsg}</span>}
                </div>
              )}
            </section>

            {/* Guests */}
            <section style={card} data-testid="push-guest" data-loaded={loaded ? 'true' : 'false'}>
              <h2 style={{ margin: 0, fontSize: '18px' }}>{t('guest.title')}</h2>
              <p style={helper}>{isAdmin ? t('guest.help') : t('company.readOnly')}</p>
              {loaded && GUEST_NOTIFICATION_TYPES.map((type) => (
                <label key={type} style={checkRow}>
                  <input type="checkbox" data-testid={`guest-type-${type}`} disabled={!isAdmin} checked={guestOn[type] ?? true}
                    onChange={(e) => setGuestOn((g) => ({ ...g, [type]: e.target.checked }))} />
                  <span>
                    <strong>{t(`guestTypes.${type}.name`)}</strong>
                    <span style={{ ...helper, display: 'block' }}>{t(`guestTypes.${type}.description`)}</span>
                  </span>
                </label>
              ))}
              {loaded && isAdmin && (
                <div style={row}>
                  <button type="button" className="btn btn-primary" data-testid="guest-save" onClick={saveGuest}>{t('save')}</button>
                  {guestMsg && <span role="status" data-testid="guest-saved" style={{ color: 'rgb(var(--success))' }}>{guestMsg}</span>}
                </div>
              )}
            </section>

            {/* Guest e-mail before pickup (migration 187) */}
            {companyId && <PickupReminderEmail companyId={companyId} />}
            </>)}
          </div>
        </div>
      </div>
    </PageContainer>
  )
}
