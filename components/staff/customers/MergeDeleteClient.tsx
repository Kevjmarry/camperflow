'use client'

import { useEffect, useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { useConfirm } from "@/components/ui/useConfirm";
import { hint } from '@/lib/ui/hint'

// Contacts cleanup (migration 179), managers only: merge a duplicate into the right client
// (merge_customers moves the bookings, fills empty fields, then deletes the duplicate) or delete a
// client without bookings (delete_customer). Both functions check the caller's company.

interface Option { id: string; full_name: string | null; email: string | null; phone: string | null }

const clean = (n: string | null) => (n ?? '').replace(/^(\[\?\]|\?)\s*/, '').trim()

export default function MergeDeleteClient({ locale, companyId, customerId, name, bookings }: {
  locale: string; companyId: string; customerId: string; name: string; bookings: number
}) {
  const t = useTranslations('staffCustomerDetail.profile.merge')
  const tHint = useTranslations('hints')
  const [confirmDialog, askConfirm] = useConfirm()
  const router = useRouter()
  const supabase = useMemo(() => createClient(), [])
  const [options, setOptions] = useState<Option[]>([])
  const [q, setQ] = useState('')
  const [into, setInto] = useState<Option | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')

  useEffect(() => {
    let alive = true
    supabase.from('customers').select('id, full_name, email, phone').eq('company_id', companyId).neq('id', customerId)
      .order('full_name').limit(5000)
      .then(({ data }) => { if (alive) setOptions((data ?? []) as Option[]) })
    return () => { alive = false }
  }, [supabase, companyId, customerId])

  const query = q.trim().toLowerCase()
  const matches = query.length < 2 ? [] : options.filter((o) =>
    clean(o.full_name).toLowerCase().includes(query) || (o.email ?? '').toLowerCase().includes(query)
    || (o.phone ?? '').replace(/\s+/g, '').includes(query.replace(/\s+/g, ''))).slice(0, 8)

  const err = (code: string) => (t.has(`errors.${code}`) ? t(`errors.${code}`) : t('errors.failed'))

  const merge = async () => {
    if (!into) return
    if (!(await askConfirm(t('confirm', { from: name, into: clean(into.full_name) || '—', n: bookings }), { danger: true }))) return
    setBusy(true); setMsg('')
    const { data, error } = await supabase.rpc('merge_customers', { p_from: customerId, p_into: into.id })
    const res = (data ?? {}) as { ok?: boolean; error?: string }
    if (error || !res.ok) { setBusy(false); setMsg(err(res.error ?? 'failed')); return }
    router.push(`/${locale}/staff/customers/${into.id}?merged=1`)
  }

  const remove = async () => {
    if (!(await askConfirm(t('deleteConfirm', { name }), { danger: true }))) return
    setBusy(true); setMsg('')
    const { data, error } = await supabase.rpc('delete_customer', { p_id: customerId })
    const res = (data ?? {}) as { ok?: boolean; error?: string }
    if (error || !res.ok) { setBusy(false); setMsg(err(res.error ?? 'failed')); return }
    router.push(`/${locale}/staff/customers?deleted=1`)
  }

  const muted: React.CSSProperties = { margin: 0, fontSize: 13, color: 'rgb(var(--muted))' }
  return (
    <div data-testid="customer-merge" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', marginTop: 'var(--space-2)', maxWidth: 560 }}>
      {confirmDialog}
      <p style={muted}>{t('help')}</p>
      <label className="label" htmlFor="merge-search">{t('search')}</label>
      <input id="merge-search" className="input" data-testid="customer-merge-search" value={q} disabled={busy}
        onChange={(e) => { setQ(e.target.value); setInto(null) }} placeholder={t('searchPlaceholder')} />
      {matches.length > 0 && !into && (
        <ul data-testid="customer-merge-options" style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
          {matches.map((o) => (
            <li key={o.id}>
              <button type="button" className="btn btn-secondary" data-testid={`customer-merge-pick-${o.id}`} {...hint(tHint('cuMergePick'))} onClick={() => setInto(o)}
                style={{ width: '100%', textAlign: 'left', justifyContent: 'flex-start', fontSize: 14 }}>
                <strong>{clean(o.full_name) || '—'}</strong>
                <span style={{ color: 'rgb(var(--muted))', marginLeft: 8, overflowWrap: 'anywhere' }}>{[o.email, o.phone].filter(Boolean).join(' · ')}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {into && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
          <p data-testid="customer-merge-into" data-id={into.id} style={{ margin: 0, fontSize: 14 }}>
            {t('willMerge', { from: name, into: clean(into.full_name) || '—', n: bookings })}
          </p>
          <button type="button" className="btn btn-primary" data-testid="customer-merge-go" {...hint(tHint('customerMerge'))} disabled={busy} onClick={merge} style={{ alignSelf: 'flex-start' }}>
            {t('button')}
          </button>
        </div>
      )}
      <hr style={{ border: 0, borderTop: '1px solid rgb(var(--border))', width: '100%', margin: 0 }} />
      {bookings > 0 ? (
        <p data-testid="customer-delete-blocked" style={muted}>{t('deleteHasBookings', { n: bookings })}</p>
      ) : (
        <button type="button" className="btn btn-secondary" data-testid="customer-delete" {...hint(tHint('customerDelete'))} disabled={busy} onClick={remove}
          style={{ alignSelf: 'flex-start', color: 'rgb(var(--danger))', borderColor: 'rgb(var(--danger) / 0.5)' }}>
          {t('delete')}
        </button>
      )}
      {msg && <p role="alert" data-testid="customer-merge-msg" style={{ ...muted, color: 'rgb(var(--danger))' }}>{msg}</p>}
    </div>
  )
}
