'use client'

import { useMemo, useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { chargeFitsStay, formatMoney, localName } from '@/lib/booking/pricing'
import { conflictWith, ruleProblems, type ExtraRule } from '@/lib/booking/extraRules'
import { additions, addonEstimate, bookedSelection, type AddonOptions } from '@/lib/guest/addons'

// Guest portal PR 3 (migration 121): the guest picks extras to add (never fewer than booked) and
// sends them as a request. guest_request_addons() checks everything again; a manager approves.

export default function GuestAddonsForm({ code, token, locale, options: allOptions }: {
  code: string; token: string; locale: string; options: AddonOptions
}) {
  const t = useTranslations('guestPortal.addons')
  // Migration 192: only extras and packages that can be booked for this stay's length (202: and season).
  const options = useMemo(() => {
    const nights = Math.round((Date.parse(allOptions.return_date) - Date.parse(allOptions.pickup_date)) / 86_400_000)
    if (!(nights > 0)) return allOptions
    const when = { seasons: allOptions.pricing?.seasons ?? [], pickupDate: allOptions.pickup_date }
    const fits = (c: AddonOptions['pricing']['charges'][number] | undefined) => !c || chargeFitsStay(c, nights, when)
    const charges = allOptions.pricing?.charges ?? []
    return {
      ...allOptions,
      extras: allOptions.extras.filter((x) => fits(charges.find((c) => c.kind === 'extra' && c.catalog_extra_id === x.catalog_extra_id))),
      packages: allOptions.packages.filter((p) => fits(charges.find((c) => c.kind === 'package' && c.id === p.id))),
    }
  }, [allOptions])
  const router = useRouter()
  const supabase = useMemo(() => createClient(), [])
  const booked = useMemo(() => bookedSelection(options), [options])
  const pending = options.request?.status === 'pending' ? options.request : null

  const [wanted, setWanted] = useState<Record<string, number>>(() => ({ ...booked.extras, ...(pending?.extras ?? {}) }))
  const [packageId, setPackageId] = useState<string | null>(pending?.package_id ?? null)
  const [note, setNote] = useState(pending?.guest_note ?? '')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const locked = options.locked

  const rules: ExtraRule[] = useMemo(() => options.extras.map((x) => ({ id: x.catalog_extra_id, requires: x.requires ?? [], excludes: x.excludes ?? [] })), [options.extras])
  const effectivePkg = booked.packageId ?? packageId
  const packageParts = useMemo(() => {
    const p = options.packages.find((x) => x.id === effectivePkg)
    const skip = new Set(options.package_skip)
    return (p?.items ?? []).map((i) => i.catalog_extra_id).filter((id) => !(booked.packageId && skip.has(id)))
  }, [options.packages, options.package_skip, effectivePkg, booked.packageId])
  const selected = useMemo(() => new Set([...Object.entries(wanted).filter(([, n]) => n > 0).map(([id]) => id), ...packageParts]), [wanted, packageParts])
  const offered = (id: string) => options.extras.some((x) => x.catalog_extra_id === id)
  const problems = ruleProblems(rules, selected)

  const nameOf = (id: string) => {
    const x = options.extras.find((e) => e.catalog_extra_id === id)
    const r = options.rule_names[id]
    return localName(x?.name_i18n ?? r?.name_i18n ?? null, locale) || x?.name || r?.name || id
  }
  const photoUrl = (path: string) => supabase.storage.from('extra-photos').getPublicUrl(path).data.publicUrl

  /** Sets a quantity; adding also adds what the extra needs (when guests can choose it). */
  const setQty = (id: string, n: number) => setWanted((prev) => {
    const next = { ...prev, [id]: Math.max(booked.extras[id] ?? 0, n) }
    if (n > (prev[id] ?? 0)) {
      const queue = [id]
      while (queue.length) {
        const cur = queue.shift()!
        for (const r of rules.find((x) => x.id === cur)?.requires ?? []) {
          if (!packageParts.includes(r) && offered(r) && !((next[r] ?? 0) > 0)) { next[r] = 1; queue.push(r) }
        }
      }
    }
    return next
  })

  const adds = additions(booked.extras, wanted)
  const hasChange = Object.keys(adds).length > 0 || (!!packageId && !booked.packageId)
  const estimate = addonEstimate(options, { extras: wanted, packageId: effectivePkg })
  const currency = options.pricing.currency

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true); setMsg(null)
    const { data, error } = await supabase.rpc('guest_request_addons', {
      p_code: code, p_token: token, p_extras: adds, p_package_id: booked.packageId ? null : packageId,
      p_estimate: estimate, p_note: note,
    })
    setBusy(false)
    const r = data as { ok?: boolean; error?: string } | null
    if (error || !r?.ok) {
      const key = r?.error && ['locked', 'disabled', 'not_available', 'no_change', 'extras_rules', 'invalid_input'].includes(r.error) ? r.error : 'generic'
      setMsg({ ok: false, text: t(`errors.${key}`) })
      return
    }
    setMsg({ ok: true, text: t('sent') })
    router.refresh()
  }

  const cancel = async () => {
    setBusy(true); setMsg(null)
    const { data } = await supabase.rpc('guest_cancel_addon_request', { p_code: code, p_token: token })
    setBusy(false)
    if ((data as { ok?: boolean } | null)?.ok) { setMsg({ ok: true, text: t('cancelled') }); router.refresh() }
    else setMsg({ ok: false, text: t('errors.generic') })
  }

  const req = options.request
  const box: React.CSSProperties = { border: '1px solid rgb(var(--border))', borderRadius: 'var(--radius)', padding: 'var(--space-3)', display: 'flex', gap: 'var(--space-3)', alignItems: 'center' }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
      {req && req.status !== 'cancelled' && (
        <div data-testid="addon-request-status" data-status={req.status} role="status" className="surface"
          style={{ padding: 'var(--space-4)', borderLeft: `4px solid rgb(var(--${req.status === 'declined' ? 'danger' : req.status === 'approved' ? 'success' : 'warning'}))` }}>
          <strong>{t(`status.${req.status}`)}</strong>
          {req.status === 'declined' && req.decline_reason && <p data-testid="addon-decline-reason" style={{ margin: 'var(--space-1) 0 0' }}>{req.decline_reason}</p>}
        </div>
      )}

      {options.lines.some((l) => l.kind === 'extra' || l.kind === 'package') && (
        <section data-testid="addons-booked">
          <h2 style={{ fontSize: 18, marginBottom: 'var(--space-2)' }}>{t('booked')}</h2>
          <ul style={{ margin: 0, paddingLeft: 'var(--space-5)' }}>
            {options.lines.filter((l) => l.kind === 'extra' || l.kind === 'package').map((l, i) => (
              <li key={i}>{localName(l.name_i18n, locale) || (l.catalog_extra_id ? nameOf(l.catalog_extra_id) : '')}{l.kind === 'extra' && l.quantity + l.included_quantity > 1 ? ` × ${l.quantity + l.included_quantity}` : ''}</li>
            ))}
          </ul>
        </section>
      )}

      {locked ? (
        <p data-testid="addons-locked" role="note" style={{ margin: 0, color: 'rgb(var(--muted))' }}>{t('locked')}</p>
      ) : (
        <form onSubmit={submit} data-testid="addons-form" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
          {!booked.packageId && options.packages.length > 0 && (
            <fieldset style={{ border: 0, padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
              <legend style={{ fontWeight: 600, marginBottom: 'var(--space-2)' }}>{t('packages')}</legend>
              <label style={box}>
                <input type="radio" name="pkg" checked={!packageId} onChange={() => setPackageId(null)} data-testid="addon-package-none" />
                {t('noPackage')}
              </label>
              {options.packages.map((p) => (
                <label key={p.id} style={box}>
                  <input type="radio" name="pkg" checked={packageId === p.id} onChange={() => setPackageId(p.id)} data-testid={`addon-package-${p.id}`} />
                  <span>
                    <strong>{localName(p.name_i18n, locale)}</strong>
                    {localName(p.description_i18n, locale) && <span style={{ display: 'block', fontSize: 13, color: 'rgb(var(--muted))' }}>{localName(p.description_i18n, locale)}</span>}
                  </span>
                </label>
              ))}
            </fieldset>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
            <span style={{ fontWeight: 600 }}>{t('extras')}</span>
            {options.extras.length === 0 && <p style={{ margin: 0, color: 'rgb(var(--muted))' }}>{t('noExtras')}</p>}
            {options.extras.map((x) => {
              const id = x.catalog_extra_id
              const qty = wanted[id] ?? 0
              const min = booked.extras[id] ?? 0
              const max = x.per_person ? 1 : Math.max(1, x.max_quantity || 1) // per-person extras: yes / no, like the widget
              const blocker = qty === 0 ? conflictWith(rules, id, selected) : null
              const inPackage = packageParts.includes(id)
              return (
                <div key={id} style={box} data-testid="addon-extra" data-extra={id} data-blocked={blocker ? 'true' : 'false'}>
                  {x.photo_path && <img src={photoUrl(x.photo_path)} alt="" loading="lazy" style={{ width: 56, height: 56, objectFit: 'cover', borderRadius: 6, flexShrink: 0 }} />}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 500 }}>{nameOf(id)}</div>
                    {localName(x.description_i18n, locale) && <div style={{ fontSize: 13, color: 'rgb(var(--muted))' }}>{localName(x.description_i18n, locale)}</div>}
                    {inPackage && <div style={{ fontSize: 12, color: 'rgb(var(--muted))' }}>{t('inPackage')}</div>}
                    {blocker && <div data-testid="addon-blocked-note" style={{ fontSize: 12, color: 'rgb(var(--warning))' }}>{t('notWith', { name: nameOf(blocker) })}</div>}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                    <button type="button" className="btn btn-secondary" aria-label={t('less')} data-testid="addon-minus" disabled={busy || qty <= min} onClick={() => setQty(id, qty - 1)} style={{ minWidth: 40 }}>−</button>
                    <span data-testid="addon-qty" style={{ minWidth: 20, textAlign: 'center' }}>{qty}</span>
                    <button type="button" className="btn btn-secondary" aria-label={t('more')} data-testid="addon-plus" disabled={busy || qty >= max || !!blocker} onClick={() => setQty(id, qty + 1)} style={{ minWidth: 40 }}>+</button>
                  </div>
                </div>
              )
            })}
          </div>

          {problems.length > 0 && (
            <ul data-testid="addons-rules" role="alert" style={{ margin: 0, paddingLeft: 'var(--space-5)', color: 'rgb(var(--danger))', fontSize: 14 }}>
              {problems.map((p, i) => <li key={i}>{'needs' in p ? t('needs', { a: nameOf(p.extra), b: nameOf(p.needs) }) : t('conflicts', { a: nameOf(p.extra), b: nameOf(p.conflicts) })}</li>)}
            </ul>
          )}

          <label style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-1)' }}>
            <span className="label">{t('note')}</span>
            <textarea className="input" rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} data-testid="addons-note"
              style={{ width: '100%', resize: 'vertical', fontFamily: 'inherit' }} />
          </label>

          <div data-testid="addons-estimate" data-amount={estimate == null ? '' : estimate.toFixed(2)} style={{ fontSize: 15 }}>
            {hasChange && estimate != null ? t('estimate', { amount: formatMoney(estimate, currency, locale) }) : t('pickSomething')}
            <span style={{ display: 'block', fontSize: 12, color: 'rgb(var(--muted))' }}>{t('estimateNote')}</span>
          </div>

          <div style={{ display: 'flex', gap: 'var(--space-3)', flexWrap: 'wrap', alignItems: 'center' }}>
            <button type="submit" className="btn btn-primary" data-testid="addons-submit" disabled={busy || !hasChange || problems.length > 0}>
              {pending ? t('update') : t('send')}
            </button>
            {pending && <button type="button" className="btn btn-secondary" data-testid="addons-cancel" disabled={busy} onClick={cancel}>{t('cancel')}</button>}
            {msg && <span role="status" data-testid="addons-msg" data-ok={msg.ok ? 'true' : 'false'} style={{ fontSize: 14, color: msg.ok ? 'rgb(var(--success))' : 'rgb(var(--danger))' }}>{msg.text}</span>}
          </div>
        </form>
      )}
    </div>
  )
}
