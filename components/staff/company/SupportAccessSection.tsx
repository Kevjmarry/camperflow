'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { hint } from '@/lib/ui/hint'

// Support access (migration 232): "Let CamperFlow set up my account". The company's own admins
// turn it on for 7 days, extend it, or turn it off (support leaves at once). Hidden for support
// people themselves (set_support_access refuses them too). Shows the latest log lines.

type LogRow = { id: string; action: string; agent_name: string | null; until: string | null; created_at: string }

export default function SupportAccessSection({ companyId }: { companyId: string }) {
  const t = useTranslations('support.settings')
  const tHint = useTranslations('hints')
  const locale = useLocale()
  const supabase = useMemo(() => createClient(), [])
  const [show, setShow] = useState(false)
  const [until, setUntil] = useState<string | null>(null)
  const [log, setLog] = useState<LogRow[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return
    const { data: me, error: meErr } = await supabase.from('staff_profiles').select('role, is_support')
      .eq('auth_user_id', user.id).eq('company_id', companyId).maybeSingle()
    if (meErr || !me || me.role !== 'admin' || me.is_support) { setShow(false); return }
    const [{ data: acc }, { data: rows }] = await Promise.all([
      supabase.from('company_support_access').select('until').eq('company_id', companyId).maybeSingle(),
      supabase.from('support_access_log').select('id, action, agent_name, until, created_at').eq('company_id', companyId)
        .order('created_at', { ascending: false }).limit(5),
    ])
    const u = (acc?.until as string | undefined) ?? null
    setUntil(u && new Date(u).getTime() > Date.now() ? u : null)
    setLog((rows as LogRow[] | null) ?? [])
    setShow(true)
  }, [supabase, companyId])

  useEffect(() => { void load() }, [load])

  if (!show) return null
  const fmt = (iso: string, time = false) => new Date(iso).toLocaleString(locale, time
    ? { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }
    : { day: 'numeric', month: 'short', year: 'numeric' })

  const set = async (days: 0 | 7) => {
    setBusy(true); setError(null)
    const { error: e } = await supabase.rpc('set_support_access', { p_days: days })
    setBusy(false)
    if (e) { setError(t('failed')); return }
    await load()
  }

  return (
    <section id="support-access" data-testid="support-access" style={{ marginBottom: 'var(--space-6)' }}>
      <h2 style={{ fontSize: '20px', marginBottom: 'var(--space-2)', color: 'rgb(var(--text))' }}>{t('title')}</h2>
      <p className="helper-text" style={{ marginBottom: 'var(--space-2)' }}>{t('intro')}</p>
      <p className="helper-text" style={{ marginBottom: 'var(--space-3)' }}>{t('limits')}</p>
      <p data-testid="support-access-state" data-on={until ? 'true' : 'false'} style={{ fontWeight: 600, marginBottom: 'var(--space-3)' }}>
        {until ? t('on', { date: fmt(until) }) : t('off')}
      </p>
      <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', marginBottom: 'var(--space-3)' }}>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => set(7)} data-testid="support-access-on" {...hint(tHint('supportAccessOn'))}>
          {until ? t('extend') : t('turnOn')}
        </button>
        {until && (
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => set(0)} data-testid="support-access-off" {...hint(tHint('supportAccessOff'))}>
            {t('turnOff')}
          </button>
        )}
      </div>
      {error && <p role="alert" style={{ color: 'rgb(var(--error))', marginBottom: 'var(--space-2)' }}>{error}</p>}
      {log.length > 0 && (
        <ul data-testid="support-access-log" style={{ listStyle: 'none', padding: 0, margin: 0, fontSize: 13, color: 'rgb(var(--muted))', display: 'grid', gap: 4 }}>
          {log.map((r) => (
            <li key={r.id}>
              {fmt(r.created_at, true)} · {t(`log.${r.action}` as 'log.grant', { name: r.agent_name ?? '', date: r.until ? fmt(r.until) : '' })}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
