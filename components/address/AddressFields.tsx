'use client'

import { useRef, useState, type CSSProperties } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { countryFromPhone, countryName, type AddressHit, type AddressParts } from '@/lib/address/lookup'

// Guest address (migration 218): one search box (postcode or street → pick from the list) that
// fills street, postcode, town and country; every field stays editable, so typing it in works too.
// Used by the booking widget (inline styles) and the staff New booking form (class names).

interface Props {
  value: AddressParts
  onChange: (next: AddressParts) => void
  /** The guest's phone: its country is the default country and comes first in the suggestions. */
  phone?: string
  required?: boolean
  /** "Company address" instead of "Address" (booking for a company). */
  company?: boolean
  /** Shows "(optional)" after the heading (staff form). */
  optional?: boolean
  testIdPrefix: string
  inputStyle?: CSSProperties
  labelStyle?: CSSProperties
  inputClassName?: string
  labelClassName?: string
  headingStyle?: CSSProperties
  helpStyle?: CSSProperties
}

/** The country to save when the guest left it empty: the phone's country, named in the page's language. */
export function withDefaultCountry(a: AddressParts, phone: string, locale: string): AddressParts {
  if (a.country.trim()) return a
  return { ...a, country: countryName(countryFromPhone(phone), locale) }
}

export default function AddressFields({
  value, onChange, phone = '', required = false, company = false, optional = false, testIdPrefix,
  inputStyle, labelStyle, inputClassName, labelClassName, headingStyle, helpStyle,
}: Props) {
  const t = useTranslations('address')
  const locale = useLocale()
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<AddressHit[]>([])
  const [state, setState] = useState<'' | 'searching' | 'none'>('')
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const seq = useRef(0)
  const cc = countryFromPhone(phone)
  const id = (k: string) => `${testIdPrefix}-${k}`

  const search = (q: string) => {
    setQuery(q)
    if (timer.current) clearTimeout(timer.current)
    if (q.trim().length < 3) { setHits([]); setState(''); return }
    setState('searching')
    const mine = ++seq.current
    timer.current = setTimeout(async () => {
      try {
        const res = await fetch(`/api/widget/address?q=${encodeURIComponent(q.trim())}&cc=${cc}`)
        const data = await res.json().catch(() => ({}))
        if (mine !== seq.current) return
        const list = Array.isArray(data.hits) ? (data.hits as AddressHit[]) : []
        setHits(list)
        setState(list.length ? '' : 'none')
      } catch {
        if (mine === seq.current) { setHits([]); setState('none') }
      }
    }, 300)
  }

  const pick = (h: AddressHit) => {
    onChange({
      street: h.street || value.street,
      postal_code: h.postal_code || value.postal_code,
      city: h.city || value.city,
      country: h.country || value.country,
    })
    setHits([]); setState(''); setQuery('')
    // A postcode or town only: the street is next.
    if (!h.street) setTimeout(() => document.getElementById(id('street'))?.focus(), 0)
  }

  const set = (k: keyof AddressParts) => (e: React.ChangeEvent<HTMLInputElement>) => onChange({ ...value, [k]: e.target.value })
  const star = required ? <span style={{ color: '#dc2626' }}> *</span> : null
  const field = (k: keyof AddressParts, label: string, auto: string, max: number, extra?: { placeholder?: string; span?: boolean }) => (
    <div style={{ minWidth: 0, ...(extra?.span ? { gridColumn: '1 / -1' } : {}) }}>
      <label htmlFor={id(k === 'postal_code' ? 'postal' : k)} className={labelClassName} style={labelStyle}>
        {label}{(k === 'street' || k === 'city') && star}
      </label>
      <input id={id(k === 'postal_code' ? 'postal' : k)} data-testid={id(k === 'postal_code' ? 'postal' : k)} type="text"
        value={value[k]} onChange={set(k)} maxLength={max} autoComplete={auto} placeholder={extra?.placeholder}
        className={inputClassName} style={{ width: '100%', ...inputStyle }} />
    </div>
  )

  return (
    <fieldset data-testid={testIdPrefix} style={{ border: 0, padding: 0, margin: 0, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
      <legend className={labelClassName} style={{ padding: 0, marginBottom: 6, fontWeight: 600, ...headingStyle }}>
        {company ? t('companyHeading') : t('heading')}{optional ? ` ${t('optional')}` : ''}{!optional && star}
      </legend>
      <div style={{ position: 'relative' }}>
        <label htmlFor={id('search')} className={labelClassName} style={labelStyle}>{t('search')}</label>
        <input id={id('search')} data-testid={id('search')} type="search" value={query} onChange={e => search(e.target.value)}
          placeholder={t('searchPlaceholder')} autoComplete="off" aria-describedby={id('search-help')}
          aria-controls={hits.length > 0 ? id('hits') : undefined /* axe: only point at the list while it is on screen */}
          className={inputClassName} style={{ width: '100%', ...inputStyle }} />
        <span id={id('search-help')} aria-live="polite" style={{ display: 'block', fontSize: 12, marginTop: 4, color: '#6b7280', ...helpStyle }}>
          {state === 'searching' ? t('searching') : state === 'none' ? t('noHits') : t('searchHelp')}
        </span>
        {hits.length > 0 && (
          <div id={id('hits')} data-testid={id('hits')} role="list"
            style={{ marginTop: 4, border: '1px solid #d1d5db', borderRadius: 8, background: '#fff', overflow: 'hidden' }}>
            {hits.map((h, i) => (
              <button key={`${h.label}-${i}`} type="button" role="listitem" data-testid={id('hit')} onClick={() => pick(h)}
                style={{ display: 'block', width: '100%', textAlign: 'left', padding: '10px 12px', minHeight: 44, fontSize: 14, color: '#111827',
                  background: 'transparent', border: 0, borderTop: i ? '1px solid #f3f4f6' : 0, cursor: 'pointer' }}>
                {h.label}
              </button>
            ))}
          </div>
        )}
      </div>
      {/* Postcode + town share one full row (EpicVans 2026-12-25: auto-fit left half of a wide row empty). */}
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 2fr)', gap: 10 }}>
        {field('street', t('street'), 'street-address', 200, { span: true })}
        {field('postal_code', t('postalCode'), 'postal-code', 20)}
        {field('city', t('city'), 'address-level2', 100)}
        {field('country', t('country'), 'country-name', 100, { placeholder: countryName(cc, locale) || undefined, span: true })}
      </div>
    </fieldset>
  )
}
