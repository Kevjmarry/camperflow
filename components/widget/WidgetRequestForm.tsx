'use client'

import { useState, useEffect, useRef, FormEvent, type ReactNode } from 'react'
import { useLocalToday } from '@/lib/hooks/useLocalToday'
import { useLocale, useTranslations } from 'next-intl'
import type { DayPrefill } from './WidgetEnquirySection'
import type { SiteChoice } from './WidgetClient'
import { quote, localName, formatMoney, isSkippable, chargeFitsStay, discountMiss, type PricingData, type PricingDiscount } from '@/lib/booking/pricing'
import type { RequestOptions, GalleryPhoto } from '@/lib/booking/requestOptions'
import WidgetQuote from './WidgetQuote'
import { termsPublicUrl } from '@/lib/legal/terms'
import { createClient } from '@/lib/supabase/client'
import { conflictWith, ruleProblems, type ExtraRule } from '@/lib/booking/extraRules'
import { isPayInFull } from '@/lib/booking/payInFull'
import { postWidgetEvent } from '@/lib/widget/events'
import { getAttribution } from '@/lib/widget/attribution'
import { balancedColumns } from '@/lib/widget/balancedColumns'
import { depositFor, instantApplies } from '@/lib/booking/instant'
import { cleanHoldHours, holdPhrase } from '@/lib/booking/holdTime'
import { cleanPhone } from '@/lib/customers/whatsapp'
import AddressFields, { withDefaultCountry } from '@/components/address/AddressFields'
import { EMPTY_ADDRESS, addressComplete, cleanIco, countryFromPhone, type AddressParts, type CompanyHit } from '@/lib/address/lookup'

// Booking system PR 5: the request-to-book form, shown instead of the enquiry form when the
// company has booking requests switched on. Sends to /api/widget/request (PR 4), which
// holds the dates for the company's hold time (215) and emails the company and the guest.

interface FormVehicle {
  id: string
  name: string
  registration: string
}

interface Props {
  companyId: string
  vehicles: FormVehicle[]
  primaryColor: string
  prefill?: DayPrefill | null
  pricing: PricingData | null
  options: RequestOptions
  /** Staff test link (176): the request is marked TEST and not emailed. */
  testToken?: string | null
  /** Locations (194): the guest's pickup and return sites. */
  siteChoice?: SiteChoice | null
  /** Are these dates free for this van (no booking, block or closed day)? Unknown = free. */
  isStayFree?: (vehicleId: string, from: string, to: string) => boolean
  /** Dates typed in the form: the calendar highlights them too. */
  onDatesChange?: (vehicleId: string, from: string, to: string) => void
  /** Phone with several vans: the van chosen above the calendar. */
  followVehicleId?: string
  /** The van chosen in the form (phone: keeps the van picker above the calendar in step). */
  onVehicleChange?: (vehicleId: string) => void
}

function hexToRgb(hex: string): string {
  const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex)
  if (!m) return '54 143 139'
  return `${parseInt(m[1], 16)} ${parseInt(m[2], 16)} ${parseInt(m[3], 16)}`
}

const INPUT_STYLE: React.CSSProperties = {
  width: '100%', padding: '9px 11px', fontSize: 15, border: '1px solid #d1d5db', borderRadius: 6,
  outline: 'none', fontFamily: 'inherit', color: '#282828', background: '#fff', boxSizing: 'border-box',
}

const LABEL_STYLE: React.CSSProperties = {
  display: 'block', fontSize: 14, fontWeight: 500, color: '#374151', marginBottom: 4,
}

const SERVER_ERRORS = ['payment_unavailable', 'dates_taken', 'too_many', 'rate_limited', 'disabled', 'invalid_dates', 'terms_required', 'terms_outdated', 'too_many_guests', 'equipment_unavailable', 'extras_rules', 'min_stay', 'location_invalid'] as const
const DAY_MS = 86_400_000

// 2026-12-26: jump to a part of the widget (the estimate, or back to the dates). Inside a website's
// frame the website scrolls, not the widget: ask it to (public/widget.js listens; a website with its
// own frame can listen for the same message), and also try the browser's own scroll.
export const SCROLL_MESSAGE = 'camperflow-widget-scroll'
function scrollToTestId(testId: string) {
  const el = document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
  if (el) scrollIntoFrameView(el)
}
/** Every in-widget jump (Back to dates, See details, Request booking) goes through here, so a website
 *  with a sticky menu can place the target below it (EpicVans 2026-12-27). */
export function scrollIntoFrameView(el: HTMLElement) {
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  if (window.parent !== window) {
    // In a website's frame: ask the website (widget.js) to scroll. It answers; only without an
    // answer (an own iframe without widget.js) the frame scrolls itself, so the two never fight.
    let answered = false
    const onAck = (e: MessageEvent) => { if (e.source === window.parent && e.data?.type === `${SCROLL_MESSAGE}-ack`) answered = true }
    window.addEventListener('message', onAck)
    window.parent.postMessage({ type: SCROLL_MESSAGE, top: Math.max(0, Math.round(el.getBoundingClientRect().top + window.scrollY)) }, '*')
    window.setTimeout(() => {
      window.removeEventListener('message', onAck)
      if (!answered) el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' })
    }, 250)
    return
  }
  el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' })
}

// Kevin 2026-12-26: photo groups split into even rows (8 → 4 + 4, 6 → 3 + 3) when they don't fit
// on one row, at the same tile size. Before it is measured (server render) it is the plain grid.
const TILE_MIN = 130
const TILE_GAP = 10
function BalancedGrid({ count, testId, children }: { count: number; testId: string; children: ReactNode }) {
  const ref = useRef<HTMLSpanElement>(null)
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const el = ref.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => setWidth(el.clientWidth))
    ro.observe(el)
    setWidth(el.clientWidth)
    return () => ro.disconnect()
  }, [])
  let columns = 'repeat(auto-fill, minmax(min(130px, calc(50% - 5px)), 1fr))'
  let cols = 0
  if (width > 0) {
    const maxCols = Math.max(2, Math.floor((width + TILE_GAP) / (TILE_MIN + TILE_GAP)))
    const tile = (width - TILE_GAP * (maxCols - 1)) / maxCols
    cols = balancedColumns(count, maxCols)
    columns = `repeat(${cols}, ${Math.floor(tile)}px)`
  }
  return (
    <span ref={ref} data-testid={testId} data-cols={cols || undefined}
      style={{ display: 'grid', width: '100%', gridTemplateColumns: columns, gap: TILE_GAP, minWidth: 0, boxSizing: 'border-box' }}>
      {children}
    </span>
  )
}

export default function WidgetRequestForm({ companyId, vehicles, primaryColor, prefill, pricing, options, testToken = null, siteChoice = null, isStayFree, onDatesChange, followVehicleId, onVehicleChange }: Props) {
  const t = useTranslations('widget')
  const tHold = useTranslations('holdTime')
  const tAddr = useTranslations('address')
  const locale = useLocale()
  const brandRgb = hexToRgb(primaryColor)

  // Short-stay link (migration 213): its van and dates are fixed.
  const stay = options.stayOffer ?? null
  const hasStay = !!stay
  const [vehicleId, setVehicleId] = useState(stay?.vehicleId ?? (vehicles.length === 1 ? vehicles[0].id : ''))
  const [pickupDate, setPickupDate] = useState(stay?.pickupDate ?? '')
  const [returnDate, setReturnDate] = useState(stay?.returnDate ?? '')
  // Preselected extras (migration 112) start ticked; required ones can't be removed.
  const [extras, setExtras] = useState<Record<string, number>>(() =>
    Object.fromEntries(options.extras.filter((x) => x.default_selected || x.required).map((x) => [x.catalog_extra_id, 1])))
  const [packageId, setPackageId] = useState<string>('')
  const [packageSkip, setPackageSkip] = useState<string[]>([])
  const [adults, setAdults] = useState('')
  const [children, setChildren] = useState('0')
  const [name, setName] = useState('') // first name (216: first name + surname)
  const [lastName, setLastName] = useState('')
  const [email, setEmail] = useState('')
  const [phone, setPhone] = useState('')
  const [whatsapp, setWhatsapp] = useState(false) // 216: "I use WhatsApp on this number"
  const [message, setMessage] = useState('')
  const [showContact, setShowContact] = useState(false) // message folded away (optional)
  // Booking for a company (migration 188): copied to the renter details when the company approves.
  const [forCompany, setForCompany] = useState(false)
  const [company, setCompany] = useState({ name: '', ico: '', dic: '', ic_dph: '' })
  // Guest address (218): everyone; for a company booking, the company's registered address.
  const [address, setAddress] = useState<AddressParts>(EMPTY_ADDRESS)
  const [icoState, setIcoState] = useState<'' | 'finding' | 'found' | 'not_found' | 'invalid'>('')
  // 2026-12-26: find the company by name (dropdown from the SK/CZ registers) instead of a button.
  const [coHits, setCoHits] = useState<CompanyHit[]>([])
  const [coOpen, setCoOpen] = useState(false)
  const [coActive, setCoActive] = useState(-1)
  const coPicked = useRef('')
  const [website, setWebsite] = useState('') // honeypot: people never see or fill this
  const [termsAccepted, setTermsAccepted] = useState(false) // T&C (migration 105): never pre-ticked
  const [submitting, setSubmitting] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const [holdHours, setHoldHours] = useState(48) // the company's hold time (215), from the API
  const [submittedTest, setSubmittedTest] = useState(false) // sent through the staff test link (176)
  const [fellBack, setFellBack] = useState(false) // instant booking: card payment unavailable, sent as a request (190)
  const [error, setError] = useState('')
  // Instant booking (migration 189): after "Book now" the guest pays the deposit on Stripe in a new tab.
  const [payment, setPayment] = useState<{ url: string; amount: number; currency: string } | null>(null)
  // Discount code (migration 173): checked in the database; competes with the other discounts (best one wins).
  const [codeInput, setCodeInput] = useState('')
  const [codeDiscount, setCodeDiscount] = useState<(PricingDiscount & { code: string }) | null>(null)
  const [codeState, setCodeState] = useState<'' | 'checking' | 'invalid' | 'limited'>('')
  // Gift voucher code (migration 182): checked in the database (guessing limit); used when the
  // company approves the request, for at most the rental price.
  const [voucherInput, setVoucherInput] = useState('')
  const [voucher, setVoucher] = useState<{ code: string; amount: number; currency: string } | null>(null)
  const [voucherState, setVoucherState] = useState<'' | 'checking' | 'invalid' | 'limited'>('')

  const returnInputRef = useRef<HTMLInputElement>(null)
  const startedAt = useRef(0)
  useEffect(() => { startedAt.current = Date.now() }, [])

  // Local date (YYYY-MM-DD) of the visitor, not UTC: after midnight in Europe UTC is still yesterday.
  const today = useLocalToday()

  // Booking-step events for the embedding page: once per vehicle + dates combination.
  const lastDatesEvent = useRef('')
  const onDatesChangeRef = useRef(onDatesChange)
  useEffect(() => { onDatesChangeRef.current = onDatesChange }, [onDatesChange])
  useEffect(() => {
    if (!pickupDate || !returnDate || returnDate <= pickupDate) return
    const key = `${vehicleId}|${pickupDate}|${returnDate}`
    if (key === lastDatesEvent.current) return
    lastDatesEvent.current = key
    postWidgetEvent('dates_selected', { vehicleId: vehicleId || undefined, from: pickupDate, to: returnDate })
    // No van chosen yet (all-vans timeline): still sent, so the timeline can move to the typed dates.
    onDatesChangeRef.current?.(vehicleId, pickupDate, returnDate)
  }, [vehicleId, pickupDate, returnDate])

  // Phone, several vans: the van picked above the calendar is the form's van too.
  useEffect(() => { if (followVehicleId && !hasStay) setVehicleId(followVehicleId) }, [followVehicleId, hasStay])


  useEffect(() => {
    if (prefill == null || hasStay) return
    setVehicleId(prefill.vehicleId)
    setPickupDate(prefill.pickupDate)
    setReturnDate(prefill.returnDate ?? '')
    if (!prefill.returnDate && !prefill.quiet) setTimeout(() => returnInputRef.current?.focus(), 100)
  }, [prefill, hasStay])

  const extraName = (id: string) => {
    const e = options.extras.find((x) => x.catalog_extra_id === id) ?? options.rule_names?.[id]
    return (e && (localName(e.name_i18n, locale) || e.name)) || ''
  }
  // Also package-only parts (named in rule_names since migration 201).
  const extraNames = Object.fromEntries([...options.extras.map((e) => e.catalog_extra_id), ...Object.keys(options.rule_names ?? {})]
    .map((id) => [id, extraName(id)]))

  // Only what the chosen vehicle offers, and (migration 192) what can be booked for this many nights.
  const stayNights = pickupDate && returnDate && returnDate > pickupDate
    ? Math.round((Date.parse(returnDate) - Date.parse(pickupDate)) / DAY_MS) : 0
  const fitsStay = (find: (c: PricingData['charges'][number]) => boolean) => {
    const c = stayNights > 0 ? pricing?.charges.find(find) : undefined
    return !c || chargeFitsStay(c, stayNights, { seasons: pricing?.seasons ?? [], pickupDate })
  }
  const visibleExtras = options.extras.filter((e) => (!vehicleId || !e.disabled_for.includes(vehicleId))
    && fitsStay((c) => c.kind === 'extra' && c.catalog_extra_id === e.catalog_extra_id))
  const visiblePackages = options.packages.filter((p) => (!vehicleId || !p.disabled_for.includes(vehicleId))
    && fitsStay((c) => c.kind === 'package' && c.id === p.id))
  // Guests (migration 112): required, at most the vehicle's seats when known.
  const nAdults = Math.floor(Number(adults) || 0)
  const nChildren = Math.max(0, Math.floor(Number(children) || 0))
  const guests = nAdults + nChildren
  const seats = vehicleId ? options.seats?.[vehicleId] : undefined
  // Per-person extras are ticked, and come in one piece per guest.
  const ownExtras = Object.fromEntries(
    visibleExtras
      .map((e) => {
        const n = e.required ? Math.max(1, extras[e.catalog_extra_id] ?? 1) : (extras[e.catalog_extra_id] ?? 0)
        return [e.catalog_extra_id, n > 0 && e.per_person ? Math.max(1, guests) : n] as const
      })
      .filter(([, n]) => n > 0),
  )
  const chosenPackage = visiblePackages.some((p) => p.id === packageId) ? packageId : ''
  const chosenPackageRow = visiblePackages.find((p) => p.id === chosenPackage)
  const nights = pickupDate && returnDate && returnDate > pickupDate
    ? Math.round((Date.parse(returnDate) - Date.parse(pickupDate)) / DAY_MS) : 0
  const units = pricing?.unit === 'day' && nights > 0 ? nights + 1 : nights
  // Package parts the guest can leave out for these dates (optional, or included for fewer units).
  const skippable = chosenPackageRow && units > 0 ? chosenPackageRow.items.filter((i) => isSkippable(i, units)) : []
  const chosenSkip = packageSkip.filter((id) => skippable.some((i) => i.catalog_extra_id === id))
  // Extras the chosen package covers (its parts not left out): pieces included. They show as
  // "Included in …" and cost 0; they are sent as extras only when the guest wants more than the
  // package gives (then only the extra pieces are charged), so stock is never counted twice.
  const coveredBy: Record<string, number> = {}
  for (const i of chosenPackageRow?.items ?? []) {
    if (chosenSkip.includes(i.catalog_extra_id) || !visibleExtras.some((x) => x.catalog_extra_id === i.catalog_extra_id)) continue
    coveredBy[i.catalog_extra_id] = (coveredBy[i.catalog_extra_id] ?? 0) + i.quantity * (i.per_person ? Math.max(1, guests) : 1)
  }
  // An extra that needs a part only a package has (e.g. Starlink unlimited data needs Starlink) is
  // hidden while that part isn't booked (package changed or part left out); it is then not chosen
  // either, so it is never charged or sent without the guest seeing it.
  const pkgOnlyNow = new Set(visiblePackages.flatMap((p) => p.items.map((i) => i.catalog_extra_id)).filter((id) => !options.extras.some((x) => x.catalog_extra_id === id)))
  const pkgPartsNow = new Set((chosenPackageRow?.items ?? []).map((i) => i.catalog_extra_id).filter((id) => !chosenSkip.includes(id)))
  const needsMissingPart = (id: string) => (visibleExtras.find((x) => x.catalog_extra_id === id)?.requires ?? []).some((r) => pkgOnlyNow.has(r) && !pkgPartsNow.has(r))
  const chosenExtras = Object.fromEntries(Object.entries(ownExtras).filter(([id, n]) => !(coveredBy[id] && n <= coveredBy[id]) && !needsMissingPart(id)))
  // Price summary: every part of the chosen package (left-out ones excluded) is listed under it,
  // package-only ones too; a part the guest added more of shows as its own extra line instead.
  const packagePartsInQuote = (chosenPackageRow?.items ?? [])
    .filter((i) => !chosenSkip.includes(i.catalog_extra_id) && !(chosenExtras[i.catalog_extra_id] > 0))
    .map((i) => ({ id: i.catalog_extra_id, qty: i.quantity * (i.per_person ? Math.max(1, guests) : 1) }))
  const money = (n: number) => (pricing ? formatMoney(n, pricing.currency, locale) : '')
  // Kevin 2026-12-23: each extra and package shows its price (this van's price when it has its own).
  const priceLabel = (find: (c: PricingData['charges'][number]) => boolean): string => {
    const c = pricing?.charges.find(find)
    if (!c || c.active === false) return ''
    const o = vehicleId ? pricing!.overrides.find((x) => x.charge_id === c.id && x.vehicle_id === vehicleId) : undefined
    if (o?.disabled) return ''
    const amount = o?.amount != null ? Number(o.amount) : Number(c.amount)
    if (c.calc === 'free' || amount === 0) return t('request.price.free')
    if (c.calc === 'per_booking') return money(amount)
    if (c.calc === 'per_unit') return t(pricing!.unit === 'day' ? 'request.price.perDay' : 'request.price.perNight', { amount: money(amount) })
    if (c.calc === 'per_week') return t('request.price.perWeek', { amount: money(amount) })
    return ''
  }
  const extraPrice = (id: string) => priceLabel((c) => c.kind === 'extra' && c.catalog_extra_id === id)
  // Kevin 2026-12-26: an extra set as "Free" that needs approval says "Free · on request" (e.g. a
  // station pickup: free, but asked for). One at price 0 that isn't set as free (e.g. an airport
  // transfer by arrangement) says only "price on request", not "Free".
  const isFreeCalc = (id: string) => !!pricing?.charges.some((c) => c.kind === 'extra' && c.catalog_extra_id === id && c.active !== false && c.calc === 'free')
  const freeOnRequest = (x: { catalog_extra_id: string; needs_approval?: boolean | null }) =>
    !!x.needs_approval && isFreeCalc(x.catalog_extra_id) && extraPrice(x.catalog_extra_id) === t('request.price.free')
  const extraPriceShown = (x: { catalog_extra_id: string; needs_approval?: boolean | null }) =>
    freeOnRequest(x) ? t('request.price.freeOnRequest')
      : x.needs_approval && extraPrice(x.catalog_extra_id) === t('request.price.free') ? ''
      : extraPrice(x.catalog_extra_id)
  // "Included free" items (Pricing box 2) come with every rental (Kevin 2026-12-25): listed as
  // included with a green tick at the top of Extras, never a tick box.
  const isIncludedFree = (id: string) => {
    const c = pricing?.charges.find((x) => x.kind === 'extra' && x.catalog_extra_id === id)
    return !!c && c.active !== false && c.calc === 'free'
  }
  const includedFree = visibleExtras.filter((x) => isIncludedFree(x.catalog_extra_id) && !x.needs_approval)
  // Parts that come only in a package (not booked on their own): listed in Extras too, ticked when
  // their package is chosen; ticking one picks the package.
  const packageOnlyParts = Array.from(new Set(visiblePackages.flatMap((p) => p.items.map((i) => i.catalog_extra_id))))
    .filter((id) => !options.extras.some((x) => x.catalog_extra_id === id))
    .map((id) => ({ id, pkg: visiblePackages.find((p) => p.items.some((i) => i.catalog_extra_id === id))! }))
  // Kevin 2026-12-25: once a package is picked, what it includes is not listed again in Extras
  // (only extras the guest could still add more of stay, e.g. a counted item).
  // A part the guest left out of the chosen package is shown only in the package's choices, not
  // again here greyed out (Kevin 2026-12-25).
  // Kevin 2026-12-26: without the package they aren't listed at all (no greyed-out "Only in …" rows);
  // with it they're in the package's own choices.
  const shownPkgParts = packageOnlyParts.filter(() => false)
  const pkgOnlyIds = new Set(packageOnlyParts.map((p) => p.id))

  // Extras phase 6 (migration 119): "needs" / "not with" rules over everything booked (standalone
  // extras and the package's parts). Picking an extra adds what it needs; anything that can't go
  // with what's booked is greyed out. The database checks the same rules on submit.
  const rules: ExtraRule[] = options.extras.map((x) => ({ id: x.catalog_extra_id, requires: x.requires ?? [], excludes: x.excludes ?? [] }))
  const ruleActive = new Set([...options.extras.map((x) => x.catalog_extra_id), ...Object.keys(options.rule_names ?? {})])
  const partsOf = (pkgId: string) => (visiblePackages.find((p) => p.id === pkgId)?.items ?? [])
    .map((i) => i.catalog_extra_id).filter((id) => pkgId !== chosenPackage || !chosenSkip.includes(id))
  const packageParts = partsOf(chosenPackage)
  const booked = new Set([...Object.keys(chosenExtras), ...packageParts])
  const offered = (id: string) => visibleExtras.some((x) => x.catalog_extra_id === id)
  const blockedNote = (x: { catalog_extra_id: string; requires?: string[] }): string | null => {
    if (chosenExtras[x.catalog_extra_id] > 0 || coveredBy[x.catalog_extra_id]) return null
    const c = conflictWith(rules, x.catalog_extra_id, booked)
    if (c) return t('request.rules.notWith', { name: extraName(c) })
    const missing = (x.requires ?? []).find((r) => ruleActive.has(r) && !booked.has(r) && !offered(r))
    return missing ? t('request.rules.needsAsk', { name: extraName(missing) }) : null
  }
  /** Sets an extra's quantity: picking it adds what it needs; removing one drops what needed it. */
  const setExtra = (id: string, n: number) => setExtras((prev) => {
    const next = { ...prev, [id]: n }
    const parts = new Set(packageParts)
    if (n > 0) {
      const queue = [id]
      while (queue.length) {
        const cur = queue.shift()!
        for (const r of rules.find((x) => x.id === cur)?.requires ?? []) {
          if (!parts.has(r) && offered(r) && !((next[r] ?? 0) > 0)) { next[r] = 1; queue.push(r) }
        }
      }
    } else {
      let changed = true
      while (changed) {
        changed = false
        for (const r of rules) {
          if ((next[r.id] ?? 0) > 0 && r.requires.some((q) => ruleActive.has(q) && !parts.has(q) && !((next[q] ?? 0) > 0))) {
            next[r.id] = 0; changed = true
          }
        }
      }
    }
    return next
  })
  /** Chooses a package; standalone extras that can't go with its parts are dropped. */
  const choosePackage = (pkgId: string) => {
    setPackageId(pkgId)
    const parts = new Set(partsOf(pkgId))
    setExtras((prev) => Object.fromEntries(Object.entries(prev).map(([id, q]) => [id, q > 0 && conflictWith(rules, id, parts) ? 0 : q])))
  }
  const photoUrl = (path: string) => createClient().storage.from('extra-photos').getPublicUrl(path).data.publicUrl
  // Migration 208: photos of package parts (package-only parts come from rule_names), the
  // "What's included?" panel per package and tap-to-enlarge. Nothing shows when no photos exist.
  const partPhoto = (id: string) => options.extras.find((x) => x.catalog_extra_id === id)?.photo_path ?? options.rule_names?.[id]?.photo_path ?? null
  const [enlarged, setEnlarged] = useState<string | null>(null)
  const [openIncluded, setOpenIncluded] = useState<string | null>(null)
  const thumb = (key: string, path: string, size: number, testId: string, fit: 'cover' | 'contain' = 'cover') => (
    <button type="button" data-testid={testId} aria-label={t('request.photoEnlarge')} aria-expanded={enlarged === key}
      onClick={(e) => { e.preventDefault(); e.stopPropagation(); setEnlarged(enlarged === key ? null : key) }}
      style={{ padding: 0, border: 'none', background: 'none', cursor: 'zoom-in', flex: '0 0 auto', lineHeight: 0 }}>
      {/* eslint-disable-next-line @next/next/no-img-element -- company photo from storage, any size */}
      <img src={photoUrl(path)} alt="" loading="lazy" style={{ width: size, height: size, objectFit: fit, borderRadius: 6, background: fit === 'contain' ? '#fff' : undefined }} />
    </button>
  )
  // Kevin 2026-12-25, one photo style: an opened photo is always the same frame (max 480 px wide,
  // 4:3, the whole photo shown on a light background, never cropped), right where it was tapped.
  const bigPhoto = (key: string, path: string) => enlarged === key && (
    <button type="button" data-testid="wf-photo-large" aria-label={t('request.photoClose')} onClick={(e) => { e.preventDefault(); e.stopPropagation(); setEnlarged(null) }}
      style={{ padding: 0, border: 'none', background: '#f3f4f6', borderRadius: 8, cursor: 'zoom-out', display: 'block', width: '100%', maxWidth: 480, aspectRatio: '4 / 3', overflow: 'hidden', marginTop: 6 }}>
      {/* eslint-disable-next-line @next/next/no-img-element -- company photo from storage, any size */}
      <img src={photoUrl(path)} alt="" style={{ width: '100%', height: '100%', objectFit: 'contain', display: 'block' }} />
    </button>
  )
  type Tile = { key: string; path: string; caption: string; tid: string; wrap?: string; captionTid?: string }
  // Every group of photos (a package's "What's included", an extra's "See photos") is this one grid:
  // equal 4:3 tiles with names, at least 2 per row on phones, about 6 on a computer; tap to open.
  // Spans only, so it can sit inside a label.
  const photoGrid = (gridTid: string, tiles: Tile[]) => (
    <span style={{ display: 'block', width: '100%', minWidth: 0 }}>
      <BalancedGrid testId={gridTid} count={tiles.length}>
        {tiles.map((x) => (
          <span key={x.key} data-testid={x.wrap} style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
            <button type="button" data-testid={x.tid} aria-label={t('request.photoEnlarge')} aria-expanded={enlarged === x.key}
              onClick={(e) => { e.preventDefault(); e.stopPropagation(); setEnlarged(enlarged === x.key ? null : x.key) }}
              style={{ padding: 0, border: 'none', background: 'none', cursor: 'zoom-in', display: 'block', width: '100%', lineHeight: 0 }}>
              {/* eslint-disable-next-line @next/next/no-img-element -- company photo from storage, any size */}
              <img src={photoUrl(x.path)} alt={x.caption} loading="lazy" style={{ width: '100%', aspectRatio: '4 / 3', objectFit: 'cover', borderRadius: 8, display: 'block' }} />
            </button>
            {x.caption && <span data-testid={x.captionTid} style={{ fontSize: 13, color: '#374151', overflowWrap: 'anywhere' }}>{x.caption}</span>}
          </span>
        ))}
      </BalancedGrid>
      {tiles.map((x) => <span key={`big-${x.key}`} style={{ display: 'contents' }}>{bigPhoto(x.key, x.path)}</span>)}
    </span>
  )
  // Migration 212: "See photos (n)" opens a swipeable row of the item's gallery right here in the
  // step (no pop-up: the widget sits in a website frame). Spans only, so it can sit inside a label.
  const [openGallery, setOpenGallery] = useState<string | null>(null)
  const gallery = (key: string, list: GalleryPhoto[] | undefined, testId: string, alwaysOpen = false) => {
    if (!list?.length) return null
    const open = alwaysOpen || openGallery === key
    return (
      // minWidth 0 / width 100%: the photo row scrolls inside the form instead of widening it (iPhone).
      <span style={{ display: 'block', minWidth: 0, width: '100%', maxWidth: '100%' }}>
        {!alwaysOpen && (
          <button type="button" className="wf-tap" data-testid={`${testId}-toggle`} aria-expanded={open}
            onClick={(e) => { e.preventDefault(); e.stopPropagation(); setOpenGallery(open ? null : key) }}
            style={{ padding: 0, border: 'none', background: 'none', color: 'rgb(var(--wt-brand-text))', fontSize: 13, textDecoration: 'underline', cursor: 'pointer' }}>
            {open ? t('request.hidePhotos') : t('request.seePhotos', { count: list.length })}
          </button>
        )}
        {open && photoGrid(testId, list.map((g, n) => ({
          key: `${key}:${n}`, path: g.path, caption: localName(g.caption_i18n ?? null, locale), tid: `${testId}-photo`, captionTid: `${testId}-caption`,
        })))}
      </span>
    )
  }
  // Extras grouped by the company's categories (in their order), uncategorised last.
  const categories = options.categories ?? []
  const extraGroups = [
    ...categories.map((c) => ({ id: c.id as string | null, name: localName(c.name_i18n, locale), items: visibleExtras.filter((x) => x.category_id === c.id) })),
    { id: null, name: categories.length ? t('request.otherExtras') : '', items: visibleExtras.filter((x) => !x.category_id || !categories.some((c) => c.id === x.category_id)) },
  ].map((g) => ({ ...g, items: g.items.filter((x) => !includedFree.includes(x) && !(chosenPackageRow && (coveredBy[x.catalog_extra_id] ?? 0) > 0
      && (x.per_person || x.required || x.max_quantity <= 1))
      // Kevin 2026-12-26: an extra that needs something only a package has (e.g. Starlink unlimited data
      // needs Starlink) shows only while that part is booked.
      && !(x.requires ?? []).some((r) => pkgOnlyIds.has(r) && !booked.has(r)))
      // Kevin 2026-12-26: extras with a photo sit together, before the ones without (order kept otherwise).
      .sort((p, q) => (q.photo_path ? 1 : 0) - (p.photo_path ? 1 : 0)) }))
    .filter((g) => g.items.length > 0)

  // Equipment availability (migration 116), checked straight against the database as anon:
  // yes/no answers only (no stock numbers). Re-checked shortly after dates, guests or choices change.
  const [eq, setEq] = useState<{ unavailable: string[]; full: string[]; packages: string[] }>({ unavailable: [], full: [], packages: [] })
  const eqKey = pickupDate && returnDate && returnDate > pickupDate
    ? JSON.stringify([pickupDate, returnDate, chosenExtras, chosenPackage, chosenSkip, nAdults, nChildren]) : ''
  useEffect(() => {
    if (!eqKey) return
    let stale = false
    const timer = setTimeout(async () => {
      const [p, r, x, pkg, skip, a, c] = JSON.parse(eqKey)
      const { data } = await createClient().rpc('check_widget_equipment', {
        p_company_id: companyId, p_pickup_date: p, p_return_date: r, p_extras: x,
        p_package_id: pkg || null, p_package_skip: pkg ? skip : [], p_adults: a || null, p_children: c,
      })
      const d = data as { ok?: boolean; unavailable?: string[]; extras_full?: string[]; packages_unavailable?: string[] } | null
      if (!stale && d?.ok) setEq({ unavailable: d.unavailable ?? [], full: d.extras_full ?? [], packages: d.packages_unavailable ?? [] })
    }, 400)
    return () => { stale = true; clearTimeout(timer) }
  }, [eqKey, companyId])
  const eqNow = eqKey ? eq : { unavailable: [], full: [], packages: [] }
  const extraOut = (id: string) => eqNow.unavailable.includes(id)
  const extraFull = (id: string) => eqNow.full.includes(id)
  const packageOut = (id: string) => eqNow.packages.includes(id)
  const unavailableNote = <span data-testid="unavailable-note" style={{ display: 'block', fontSize: 12, color: '#b91c1c' }}>{t('request.unavailable')}</span>

  // Booked, blocked or closed dates (e.g. winter): no price estimate, and the request can't be sent.
  const datesTaken = !!(isStayFree && vehicleId && pickupDate && returnDate > pickupDate && !isStayFree(vehicleId, pickupDate, returnDate))
  // Shorter than the minimum stay: the quote shows the minimum and the request can't be sent either.
  const belowMinStay = !!(pricing && vehicleId && pickupDate && returnDate > pickupDate && (() => {
    const q = quote(pricing, { vehicleId, pickupDate, returnDate })
    return !q.ok && q.reason === 'min_stay'
  })())
  const tooManyGuests = seats != null && guests > seats
  const cannotSend = datesTaken || belowMinStay || tooManyGuests
  // The code's discount joins the company's discounts; the calculator picks the biggest that fits.
  const quotePricing = pricing && codeDiscount ? { ...pricing, discounts: [...(pricing.discounts ?? []), codeDiscount] } : pricing
  const codeQuote = quotePricing && codeDiscount && vehicleId && pickupDate && returnDate > pickupDate
    ? quote(quotePricing, { vehicleId, pickupDate, returnDate, extras: chosenExtras, packageId: chosenPackage || null, adults: nAdults || null, children: nChildren, packageSkip: chosenSkip, discountPercent: pricing?.rebook?.percent ?? null, autoDiscounts: true })
    : null
  // Before dates are chosen the code just shows as accepted.
  const codeWins = !!codeDiscount && (!codeQuote || (codeQuote.ok && codeQuote.lines.some((l) => l.discountId === codeDiscount.id)))
  // Why the code doesn't fit this trip (204): seasons, pickup dates, nights or van, said plainly.
  const codeMiss = codeDiscount && !codeWins && pricing?.today && vehicleId && pickupDate && returnDate > pickupDate
    ? discountMiss(codeDiscount, { vehicleId, pickupDate, returnDate }, Math.round((Date.parse(`${returnDate}T00:00:00Z`) - Date.parse(`${pickupDate}T00:00:00Z`)) / 86_400_000), pricing.today, pricing.seasons, pricing.unit)
    : null
  // 206: a season-limited code that covers only some nights of the trip: say how many, and how to get more.
  const codePart = codeWins && codeQuote?.ok ? codeQuote.lines.find((l) => l.discountId === codeDiscount!.id)?.seasonUnits ?? null : null
  const shortDate = (iso?: string | null) => iso ? new Date(`${iso}T12:00:00Z`).toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '…'
  const codeMissText = !codeDiscount || !codeMiss ? null
    : codeMiss === 'season' && codeDiscount.season_names?.length ? t('request.code.why.season', { seasons: codeDiscount.season_names.join(', ') })
    : codeMiss === 'pickup_dates' ? t('request.code.why.pickupDates', { from: shortDate(codeDiscount.pickup_from), to: shortDate(codeDiscount.pickup_to) })
    : codeMiss === 'min_nights' ? t('request.code.why.minNights', { n: codeDiscount.min_nights ?? 0 })
    : codeMiss === 'vehicle' ? t('request.code.why.vehicle')
    : null
  // Instant booking (migration 189): "Book now" with a deposit for this van and date. With a gift
  // voucher it stays a request (the voucher is used when the company approves). The API works the
  // price out again on the server; this is what the guest sees.
  const instantQuote = options.instant && quotePricing && vehicleId && pickupDate && returnDate > pickupDate
    ? quote(quotePricing, { vehicleId, pickupDate, returnDate, extras: chosenExtras, packageId: chosenPackage || null, adults: nAdults || null, children: nChildren, packageSkip: chosenSkip, discountPercent: pricing?.rebook?.percent ?? null, autoDiscounts: true })
    : null
  // The running total (2026-12-26): shown under the trip and the extras, and on the direct link as a
  // bar that stays on screen, so the price isn't only at the very bottom on phones.
  const liveQuote = !datesTaken && quotePricing && vehicleId && pickupDate && returnDate > pickupDate
    ? quote(quotePricing, { vehicleId, pickupDate, returnDate, extras: chosenExtras, packageId: chosenPackage || null, adults: nAdults || null, children: nChildren, packageSkip: chosenSkip, discountPercent: pricing?.rebook?.percent ?? null, autoDiscounts: true })
    : null
  const liveTotal = liveQuote?.ok ? formatMoney(liveQuote.total, liveQuote.currency, locale) : null
  // Opened by its own link (not inside a website's frame): the page scrolls itself, so a bar and a
  // back-to-top button can stay on screen. Inside a frame the website scrolls; see scrollToTestId.
  const [standalone, setStandalone] = useState(false)
  const [quoteInView, setQuoteInView] = useState(false)
  const [scrolledFar, setScrolledFar] = useState(false)
  useEffect(() => {
    if (window.parent !== window) return
    setStandalone(true)
    const onScroll = () => setScrolledFar(window.scrollY > 700)
    onScroll()
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [])
  useEffect(() => {
    if (!standalone || !liveTotal) return
    const el = document.querySelector('[data-testid="widget-quote"]')
    if (!el) { setQuoteInView(false); return }
    const io = new IntersectionObserver(([e]) => setQuoteInView(e.isIntersecting))
    io.observe(el)
    return () => io.disconnect()
  }, [standalone, liveTotal])
  const instantOn = !voucher && !!instantQuote?.ok && instantQuote.total > 0 && instantApplies(options.instant, vehicleId, pickupDate)
  const instantDeposit = instantOn && instantQuote?.ok ? depositFor(options.instant!, instantQuote.total) : 0
  const applyCode = async () => {
    const code = codeInput.trim().toUpperCase()
    if (!code) return
    if (!/^[A-Z0-9_-]{3,30}$/.test(code)) { setCodeState('invalid'); return }
    setCodeState('checking')
    const { data } = await createClient().rpc('check_discount_code', { p_company_id: companyId, p_code: code })
    const d = data as (PricingDiscount & { error?: string }) | null
    if (d?.id) { setCodeDiscount({ ...d, value: Number(d.value), code }); setCodeState('') }
    else setCodeState(d?.error === 'rate_limited' ? 'limited' : 'invalid') // too many wrong codes (migration 175)
  }

  const applyVoucher = async () => {
    const code = voucherInput.trim().toUpperCase().replace(/\s+/g, '')
    const full = /^[0-9A-F]{8}$/.test(code) ? `${code.slice(0, 4)}-${code.slice(4)}` : code
    if (!/^[0-9A-F]{4}-[0-9A-F]{4}$/.test(full)) { setVoucherState('invalid'); return }
    setVoucherState('checking')
    const { data } = await createClient().rpc('check_voucher_code', { p_company_id: companyId, p_code: full })
    const d = data as { ok?: boolean; amount?: number; currency?: string; error?: string } | null
    if (d?.ok) { setVoucher({ code: full, amount: Number(d.amount), currency: d.currency ?? 'EUR' }); setVoucherState('') }
    else setVoucherState(d?.error === 'rate_limited' ? 'limited' : 'invalid')
  }

  // Guest address (218): the company's name and registered address from its IČO (SK RPO / CZ ARES).
  const pickCompany = (c: CompanyHit) => {
    coPicked.current = c.ico
    setCompany(prev => ({ ...prev, name: c.name, ico: c.ico, dic: c.dic || prev.dic }))
    setAddress({ street: c.street, postal_code: c.postal_code, city: c.city, country: c.country })
    setIcoState('found'); setCoOpen(false); setCoHits([]); setCoActive(-1)
  }
  // Name typed (3+ letters): matching companies from the registers, after a short pause.
  useEffect(() => {
    if (!forCompany) return
    const q = company.name.trim()
    if (q.length < 3 || coPicked.current) { setCoHits([]); return }
    let stale = false
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/widget/company?q=${encodeURIComponent(q)}&cc=${countryFromPhone(phone)}`)
        const data = await res.json().catch(() => ({}))
        if (stale) return
        setCoHits(Array.isArray(data.companies) ? data.companies as CompanyHit[] : [])
        setCoActive(-1)
      } catch { if (!stale) setCoHits([]) }
    }, 400)
    return () => { stale = true; clearTimeout(timer) }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- phone only picks the register order
  }, [company.name, forCompany])
  // A full IČO typed: looked up by itself (no button).
  useEffect(() => {
    if (!forCompany) return
    const ico = cleanIco(company.ico)
    if (!ico || ico.length !== 8 || company.ico.replace(/\s+/g, '').length < 8 || ico === coPicked.current) { if (icoState === 'not_found' || icoState === 'finding') setIcoState(''); return }
    let stale = false
    const timer = setTimeout(async () => {
      setIcoState('finding')
      try {
        const res = await fetch(`/api/widget/company?ico=${ico}&cc=${countryFromPhone(phone)}`)
        const data = await res.json().catch(() => ({}))
        if (stale) return
        const c = data.company as CompanyHit | undefined
        if (!res.ok || !c) { setIcoState('not_found'); return }
        pickCompany(c)
      } catch { if (!stale) setIcoState('not_found') }
    }, 500)
    return () => { stale = true; clearTimeout(timer) }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs when the IČO changes
  }, [company.ico, forCompany])

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    setError('')
    if (vehicles.length > 1 && !vehicleId) { setError(t('enquiry.errorVehicle')); return }
    if (!name.trim() || !lastName.trim() || !email.trim() || !phone.trim() || !pickupDate || !returnDate) { setError(t('enquiry.errorRequired')); return }
    if (!cleanPhone(phone)) { setError(t('request.errors.invalid_phone')); return }
    if (returnDate <= pickupDate) { setError(t('enquiry.errorReturnDate')); return }
    if (datesTaken) { setError(t('request.errors.dates_taken')); return }
    if (nAdults < 1) { setError(t('request.errors.adults')); return }
    if ((chosenPackage && packageOut(chosenPackage)) || Object.keys(chosenExtras).some(extraOut)) { setError(t('request.errors.equipment_unavailable')); return }
    if (ruleProblems(rules, booked, ruleActive).length > 0) { setError(t('request.errors.extras_rules')); return }
    if (seats != null && guests > seats) { setError(t('request.errors.seats', { n: seats })); return }
    if (forCompany && !company.name.trim()) { setError(t('request.company.nameRequired')); return }
    if (!addressComplete(address)) { setError(tAddr('required')); return }
    if (options.terms && !termsAccepted) { setError(t('request.terms.required')); return }
    if (pricing) {
      const q = quote(pricing, { vehicleId, pickupDate, returnDate })
      if (!q.ok && q.reason === 'min_stay') {
        // Per-day companies: the stored minimum is in nights; guests see it as days (nights + 1).
        setError(pricing.unit === 'day' ? t('request.errors.minStayDays', { n: (q.minNights ?? 1) + 1 }) : t('request.errors.minStay', { n: q.minNights ?? 1 }))
        return
      }
    }

    setSubmitting(true)
    try {
      const res = await fetch('/api/widget/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          companyId, vehicleId, pickupDate, returnDate,
          name: `${name.trim()} ${lastName.trim()}`, firstName: name.trim(), lastName: lastName.trim(),
          email: email.trim(), phone: phone.trim(), whatsapp, message: message.trim(),
          company: forCompany && company.name.trim() ? company : null, // booking for a company (188)
          address: withDefaultCountry(address, phone, locale), // guest address (218)
          locale, extras: chosenExtras, packageId: chosenPackage || null,
          adults: nAdults, children: nChildren, packageSkip: chosenPackage ? chosenSkip : [],
          website, startedAt: startedAt.current,
          termsDocumentId: options.terms && termsAccepted ? options.terms.id : null,
          rebookCode: options.rebook?.code ?? null, // returning-guest discount (migration 125)
          discountCode: codeDiscount?.code ?? null, // discount code (migration 173), checked again by the API
          voucherCode: voucher?.code ?? null, // gift voucher (migration 182), checked again by the database
          stayToken: stay?.token ?? null, // short-stay link (213): checked by the API, closed by this request
          testToken, // staff test link (176): checked by the API; the request is marked TEST and not emailed
          attribution: getAttribution(), // where the request came from (158); kept only if the company allows it
          instant: instantOn, // instant booking (189): the API checks again and returns the payment link
          pickupLocationId: siteChoice?.pickupId ?? null, // locations (194): checked again by the API and the database
          returnLocationId: siteChoice?.returnId ?? null,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (res.ok && data.instant?.url) {
        setPayment({ url: String(data.instant.url), amount: Number(data.instant.amount), currency: String(data.instant.currency) })
      } else if (res.ok) {
        setSubmitted(true)
        setSubmittedTest(data.test === true)
        setHoldHours(cleanHoldHours(data.holdHours))
        setFellBack(data.instantFallback === true)
        // A staff test request is not a real lead: no "request sent" event for the website's analytics.
        if (data.test !== true) postWidgetEvent('request_sent', { vehicleId: vehicleId || undefined, from: pickupDate, to: returnDate, value: data.estimatedTotal, currency: data.currency })
      } else {
        const code = (SERVER_ERRORS as readonly string[]).includes(data.error) ? data.error : null
        setError(code ? t(`request.errors.${code}`) : t('enquiry.errorGeneric'))
      }
    } catch {
      setError(t('enquiry.errorNetwork'))
    } finally {
      setSubmitting(false)
    }
  }

  // Instant booking: the dates are held for 30 minutes while the guest pays on Stripe (its own tab:
  // Stripe can't open inside the company's website). The booking is confirmed when the payment arrives.
  if (payment) {
    return (
      <div data-testid="instant-pay-step" style={{
        padding: '20px 24px', background: `rgb(${brandRgb} / 0.08)`, border: `1px solid rgb(${brandRgb} / 0.30)`,
        borderRadius: 8, fontSize: 14, color: '#282828', lineHeight: 1.6, display: 'flex', flexDirection: 'column', gap: 10,
      }}>
        <div style={{ fontWeight: 600, fontSize: 15 }}>{t('instant.payTitle')}</div>
        <div>{t('instant.payText', { amount: formatMoney(payment.amount, payment.currency, locale) })}</div>
        <div>
          <a href={payment.url} target="_blank" rel="noopener noreferrer" data-testid="instant-pay" style={{
            display: 'inline-block', padding: '10px 24px', fontSize: 14, fontWeight: 600, color: 'rgb(var(--wt-on-brand))', textDecoration: 'none',
            background: `rgb(${brandRgb})`, borderRadius: 6,
          }}>{t('instant.payButton', { amount: formatMoney(payment.amount, payment.currency, locale) })}</a>
        </div>
        <div style={{ fontSize: 12, color: '#6b7280' }}>{t('instant.payHelp')}</div>
      </div>
    )
  }

  if (submitted) {
    return (
      <div data-testid="request-success" style={{
        padding: '20px 24px', background: `rgb(${brandRgb} / 0.08)`, border: `1px solid rgb(${brandRgb} / 0.30)`,
        borderRadius: 8, fontSize: 14, color: '#282828', lineHeight: 1.6,
      }}>
        <div style={{ fontWeight: 600, marginBottom: 4, fontSize: 15 }}>{t('request.successTitle')}</div>
        {submittedTest ? <span data-testid="request-success-test">{t('request.testSuccess')}</span> : t('request.successMessage', { hold: holdPhrase(tHold, holdHours) })}
        {fellBack && <div data-testid="instant-fallback" style={{ marginTop: 8, fontSize: 13 }}>{t('instant.fallback')}</div>}
      </div>
    )
  }

  const sectionTitle: React.CSSProperties = { fontSize: 14, fontWeight: 600, color: '#282828', margin: '0 0 8px' }
  // Form layout (Kevin 2026-12-13): three numbered steps; on wide screens two columns with the price
  // summary and the send button kept in view. All fields stay on one page (nothing hidden behind "Next").
  const hasExtrasStep = visiblePackages.length > 0 || visibleExtras.length > 0
  const tripDone = !!(vehicleId && pickupDate && returnDate > pickupDate && nAdults >= 1)
  const detailsDone = !!(name.trim() && lastName.trim() && email.trim() && cleanPhone(phone) && addressComplete(address) && (!options.terms || termsAccepted))
  const stepList = [
    { key: 'trip', done: tripDone },
    ...(hasExtrasStep ? [{ key: 'extras', done: tripDone }] : []),
    { key: 'details', done: detailsDone },
  ]
  const stepNo = (key: string) => stepList.findIndex((x) => x.key === key) + 1
  const stepHead = (key: string) => (
    <h3 data-testid={`wf-step-${key}`} data-done={stepList.find((x) => x.key === key)?.done ? 'true' : 'false'}
      style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 15, fontWeight: 600, color: '#282828', margin: 0 }}>
      <span aria-hidden style={{ width: 22, height: 22, borderRadius: 11, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 12,
        color: stepList.find((x) => x.key === key)?.done ? '#fff' : 'rgb(var(--wt-on-brand))', background: stepList.find((x) => x.key === key)?.done ? '#15803d' : `rgb(${brandRgb})` }}>
        {stepList.find((x) => x.key === key)?.done ? '✓' : stepNo(key)}
      </span>
      {t(`request.steps.${key}`)}
    </h3>
  )
  const stepBox: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 16, padding: 16, border: '1px solid #e5e7eb', borderRadius: 10, background: '#fff', minWidth: 0 }
  const linkBtn: React.CSSProperties = { background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontSize: 13, color: 'rgb(var(--wt-brand-text))', textDecoration: 'underline', fontFamily: 'inherit' }
  const inlineTotal = (where: string) => liveTotal && (
    <p data-testid={`wf-inline-total-${where}`} style={{ margin: 0, display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 10, fontSize: 14, color: '#282828', borderTop: '1px solid #f0f0f0', paddingTop: 10 }}>
      <strong>{t('request.inlineTotal', { amount: liveTotal })}</strong>
      <button type="button" className="wf-tap" data-testid={`wf-inline-total-${where}-details`} onClick={() => scrollToTestId('widget-quote')} style={linkBtn}>
        {t('request.seeDetails')}
      </button>
    </p>
  )

  return (
    <form onSubmit={handleSubmit} className="wf-grid" noValidate data-testid="request-form">
      <style>{`
        /* Kevin 2026-12-24: one wide column; the price summary and the send button come last. */
        .wf-grid { display: flex; flex-direction: column; gap: 16px; width: 100%; font-size: 15px; } /* full width, like the calendar (Kevin 2026-12-26) */
        .wf-main, .wf-summary { display: flex; flex-direction: column; gap: 16px; min-width: 0; }
        /* 2026-12-26: small text links get a finger-sized tap area on phones. */
        @media (max-width: 640px) { .wf-tap { min-height: 44px; display: inline-flex; align-items: center; } }
      `}</style>
      <div className="wf-main">
      <ol data-testid="wf-steps" aria-label={t('request.steps.label')}
        style={{ display: 'flex', gap: 6, flexWrap: 'wrap', listStyle: 'none', padding: 0, margin: 0, fontSize: 12, color: '#6b7280' }}>
        {stepList.map((x, i) => (
          <li key={x.key} data-testid={`wf-steps-${x.key}`} data-done={x.done ? 'true' : 'false'} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            {i > 0 && <span aria-hidden>›</span>}
            <span style={{ fontWeight: 600, color: x.done ? '#15803d' : '#374151' }}>{x.done ? '✓' : i + 1}</span>
            {t(`request.steps.${x.key}`)}
          </li>
        ))}
      </ol>

      <section style={stepBox} data-testid="wf-section-trip">
      {stepHead('trip')}
      {stay && (
        <p data-testid="stay-offer" style={{ margin: 0, padding: '8px 12px', borderRadius: 8, background: `rgb(${brandRgb} / 0.08)`, border: `1px solid rgb(${brandRgb} / 0.30)`, fontSize: 14 }}>
          <strong>{t('request.stayOffer.title')}</strong>{' '}
          {stay.unitPrice != null && pricing
            ? t(pricing.unit === 'day' ? 'request.stayOffer.priceDays' : 'request.stayOffer.priceNights', {
                n: Math.round((Date.parse(stay.returnDate) - Date.parse(stay.pickupDate)) / 86_400_000) + (pricing.unit === 'day' ? 1 : 0),
                price: money(stay.unitPrice) })
            : t('request.stayOffer.plain')}
        </p>
      )}
      {vehicles.length > 1 && (
        <div>
          <label htmlFor="wf-vehicle" style={LABEL_STYLE}>
            {t('enquiry.vehicleLabel')} <span style={{ color: '#ef4444' }}>*</span>
          </label>
          <select id="wf-vehicle" value={vehicleId} onChange={e => { setVehicleId(e.target.value); /* Cowork 2026-12-26: the calendar's van picker follows */ if (e.target.value) onVehicleChange?.(e.target.value) }} style={{ ...INPUT_STYLE, cursor: 'pointer' }} required disabled={!!stay}>
            <option value="">{t('enquiry.vehiclePlaceholder')}</option>
            {vehicles.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
          </select>
        </div>
      )}

      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
        <div style={{ flex: '1 1 160px' }}>
          <label htmlFor="wf-pickup" style={LABEL_STYLE}>
            {t('enquiry.pickupLabel')} <span style={{ color: '#ef4444' }}>*</span>
          </label>
          <input id="wf-pickup" type="date" min={today || undefined} value={pickupDate} style={INPUT_STYLE} required readOnly={!!stay}
            onChange={e => { setPickupDate(e.target.value); if (returnDate && e.target.value >= returnDate) setReturnDate('') }} />
        </div>
        <div style={{ flex: '1 1 160px' }}>
          <label htmlFor="wf-return" style={LABEL_STYLE}>
            {t('enquiry.returnLabel')} <span style={{ color: '#ef4444' }}>*</span>
          </label>
          <input id="wf-return" ref={returnInputRef} type="date" min={pickupDate || today || undefined} value={returnDate}
            onChange={e => setReturnDate(e.target.value)} style={INPUT_STYLE} required readOnly={!!stay} />
        </div>
      </div>

      <fieldset style={{ border: 'none', padding: 0, margin: 0 }} data-testid="request-guests">
        <legend style={sectionTitle}>{t('request.guestsTitle')}</legend>
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
          <div style={{ flex: '1 1 120px' }}>
            <label htmlFor="wf-adults" style={LABEL_STYLE}>{t('request.adults')} <span style={{ color: '#ef4444' }}>*</span></label>
            <input id="wf-adults" data-testid="request-adults" type="number" inputMode="numeric" min={1} max={seats != null ? Math.max(1, seats - nChildren) : 99}
              value={adults} onChange={e => setAdults(e.target.value)} style={INPUT_STYLE} required />
          </div>
          <div style={{ flex: '1 1 120px' }}>
            <label htmlFor="wf-children" style={LABEL_STYLE}>{t('request.children')}</label>
            <input id="wf-children" data-testid="request-children" type="number" inputMode="numeric" min={0} max={seats != null ? Math.max(0, seats - Math.max(1, nAdults)) : 99}
              value={children} onChange={e => setChildren(e.target.value)} style={INPUT_STYLE} />
          </div>
        </div>
        {/* Adults and children together, said straight away (Kevin 2026-12-25), not only on Send. */}
        {seats != null && guests > seats
          ? <p role="alert" data-testid="request-seats-over" style={{ margin: '4px 0 0', fontSize: 12, color: '#b91c1c', fontWeight: 600 }}>{t('request.errors.seats', { n: seats })}</p>
          : seats != null && <p data-testid="request-seats-note" style={{ margin: '4px 0 0', fontSize: 12, color: '#666' }}>{t('request.seatsNote', { n: seats })}</p>}
      </fieldset>
      {inlineTotal('trip')}
      </section>

      {hasExtrasStep && (
      <section style={stepBox} data-testid="wf-section-extras">
      {stepHead('extras')}

      {visiblePackages.length > 0 && (
        <fieldset style={{ border: 'none', padding: 0, margin: 0, minWidth: 0 }}>
          <legend style={sectionTitle}>{t('request.packageTitle')}</legend>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <label style={{ display: 'flex', gap: 8, fontSize: 14, cursor: 'pointer' }}>
              <input type="radio" name="wf-package" id="wf-package-none" checked={chosenPackage === ''} onChange={() => choosePackage('')} />
              {t('request.packageNone')}
            </label>
            {visiblePackages.map(p => {
              const perks = localName(p.description_i18n, locale)
              const items = p.items.map(i => `${extraName(i.catalog_extra_id)}${i.quantity > 1 ? ` × ${i.quantity}` : ''}`).filter(Boolean)
              // One "What's included" link (Kevin 2026-12-23): the package's photos and its parts together.
              const galleryCount = p.gallery?.length ?? 0
              const hasPanel = galleryCount > 0 || !!p.photo_path || p.items.some(i => partPhoto(i.catalog_extra_id))
              const panelOpen = openIncluded === p.id
              const pkgPrice = priceLabel((c) => c.kind === 'package' && c.id === p.id)
              return (
                <div key={p.id} style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
                <label data-unavailable={packageOut(p.id) ? 'true' : 'false'}
                  style={{ display: 'flex', gap: 8, fontSize: 14, cursor: packageOut(p.id) && chosenPackage !== p.id ? 'not-allowed' : 'pointer', alignItems: 'flex-start', opacity: packageOut(p.id) ? 0.6 : 1 }}>
                  <input type="radio" name="wf-package" id={`wf-package-${p.id}`} data-testid={`package-${p.id}`}
                    disabled={packageOut(p.id) && chosenPackage !== p.id}
                    checked={chosenPackage === p.id} onChange={() => choosePackage(p.id)} style={{ marginTop: 3 }} />
                  {p.photo_path && thumb(`p:${p.id}`, p.photo_path, 56, `package-photo-${p.id}`)}
                  <span>
                    <span style={{ fontWeight: 500 }}>{localName(p.name_i18n, locale)}</span>
                    {pkgPrice && <span data-testid={`package-price-${p.id}`} style={{ fontSize: 13, color: '#374151' }}> · {pkgPrice}</span>}
                    {perks && <span data-testid={`package-desc-${p.id}`} style={{ display: 'block', fontSize: 13, color: '#666', whiteSpace: 'pre-line' }}>{perks}</span>}
                    {/* Kevin 2026-12-25: with a "What's included" panel the contents are not listed a third time. */}
                    {items.length > 0 && !hasPanel && (
                      <span data-testid={`package-includes-${p.id}`} style={{ display: 'block', fontSize: 12, color: '#666' }}>{t('request.packageIncludes', { items: items.join(', ') })}</span>
                    )}
                    {packageOut(p.id) && unavailableNote}
                  </span>
                </label>
                {p.photo_path && bigPhoto(`p:${p.id}`, p.photo_path)}
                {hasPanel && (
                  <button type="button" className="wf-tap" data-testid={`package-included-${p.id}`} aria-expanded={panelOpen}
                    onClick={() => setOpenIncluded(panelOpen ? null : p.id)}
                    style={{ alignSelf: 'flex-start', marginLeft: 26, padding: 0, border: 'none', background: 'none', color: 'rgb(var(--wt-brand-text))', fontSize: 13, textDecoration: 'underline', cursor: 'pointer' }}>
                    {panelOpen ? t('request.whatsIncludedHide') : galleryCount > 0 ? t('request.whatsIncludedPhotos', { count: galleryCount }) : t('request.whatsIncluded')}
                  </button>
                )}
                {hasPanel && panelOpen && (
                  <div data-testid={`package-panel-${p.id}`} style={{ alignSelf: 'stretch', marginLeft: 26, padding: '10px 12px', border: '1px solid #e5e5e5', borderRadius: 8, display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0, maxWidth: 'calc(100% - 26px)', boxSizing: 'border-box' }}>
                    {/* Kevin 2026-12-24: one grid of every photo (the package's gallery, or its own photo,
                        then each part's photo), side by side with names; tap to enlarge. No sideways strip. */}
                    {(() => {
                      const partName = (i: { catalog_extra_id: string; quantity: number }) => `${extraName(i.catalog_extra_id)}${i.quantity > 1 ? ` × ${i.quantity}` : ''}`
                      const tiles: Tile[] = [
                        ...(galleryCount > 0
                          ? (p.gallery ?? []).map((g, n) => ({ key: `gp:${p.id}:${n}`, path: g.path, caption: localName(g.caption_i18n ?? null, locale), tid: `package-gallery-${p.id}-photo`, captionTid: `package-gallery-${p.id}-caption` }))
                          : p.photo_path ? [{ key: `pk:${p.id}`, path: p.photo_path, caption: '', tid: `package-panel-photo-${p.id}` }] : []),
                        // A package with its own gallery shows only that (Kevin 2026-12-25: the parts' photos repeated it).
                        ...p.items.filter((i) => galleryCount === 0 && partPhoto(i.catalog_extra_id)).map((i) => ({
                          key: `pp:${p.id}:${i.catalog_extra_id}`, path: partPhoto(i.catalog_extra_id)!, caption: partName(i),
                          tid: `package-panel-part-photo-${i.catalog_extra_id}`, wrap: `package-panel-part-${i.catalog_extra_id}`,
                        })),
                      ]
                      const plain = galleryCount > 0 ? [] : p.items.filter((i) => !partPhoto(i.catalog_extra_id)) // with a gallery the description says it all (Kevin 2026-12-26)
                      return (<>
                        {tiles.length > 0 && photoGrid(`package-gallery-${p.id}`, tiles)}
                        {plain.length > 0 && (
                          <ul style={{ margin: 0, paddingLeft: 18, fontSize: 14, display: 'flex', flexDirection: 'column', gap: 4 }}>
                            {plain.map((i) => <li key={i.catalog_extra_id} data-testid={`package-panel-part-${i.catalog_extra_id}`}>{partName(i)}</li>)}
                          </ul>
                        )}
                      </>)
                    })()}
                  </div>
                )}
                </div>
              )
            })}
          </div>
          {skippable.length > 0 && (
            <div data-testid="package-choices" style={{ marginTop: 10, padding: '10px 12px', border: '1px solid #e5e5e5', borderRadius: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span style={{ fontSize: 13, color: '#374151' }}>{t('request.packageChoices')}</span>
              {skippable.map(i => {
                const extraUnits = i.included_units != null ? Math.max(0, units - i.included_units) : 0
                const pieces = i.quantity * (i.per_person ? Math.max(1, guests) : 1)
                const cost = extraUnits > 0 && i.extension_amount != null ? Number(i.extension_amount) * extraUnits * pieces : 0
                return (
                  <label key={i.catalog_extra_id} style={{ display: 'flex', gap: 8, fontSize: 14, cursor: 'pointer', alignItems: 'flex-start' }}>
                    {partPhoto(i.catalog_extra_id) && thumb(`pc:${i.catalog_extra_id}`, partPhoto(i.catalog_extra_id)!, 32, `package-take-photo-${i.catalog_extra_id}`)}
                    <span style={{ flex: 1, minWidth: 0 }}>
                      {extraName(i.catalog_extra_id)}
                      {partPhoto(i.catalog_extra_id) && bigPhoto(`pc:${i.catalog_extra_id}`, partPhoto(i.catalog_extra_id)!)}
                      {extraUnits > 0 && i.included_units != null && (
                        <span style={{ display: 'block', fontSize: 12, color: '#666' }}>
                          {t(pricing?.unit === 'day' ? 'request.extendNoteDays' : 'request.extendNote', { included: i.included_units, extra: extraUnits })}{cost > 0 && pricing ? ` · +${money(cost)}` : ''}
                        </span>
                      )}
                    </span>
                    {/* Kevin 2026-12-26: every tick box on the right, like the extras. */}
                    <input type="checkbox" data-testid={`package-take-${i.catalog_extra_id}`} checked={!chosenSkip.includes(i.catalog_extra_id)}
                      onChange={e => setPackageSkip(prev => e.target.checked ? prev.filter(x => x !== i.catalog_extra_id) : [...prev, i.catalog_extra_id])}
                      style={{ width: 18, height: 18, marginTop: 3, flex: '0 0 auto' }} />
                  </label>
                )
              })}
            </div>
          )}
        </fieldset>
      )}

      {(extraGroups.length > 0 || shownPkgParts.length > 0 || includedFree.length > 0) && (
        <fieldset style={{ border: 'none', padding: 0, margin: 0, minWidth: 0 }}>
          <legend style={sectionTitle}>{t('request.extrasTitle')}</legend>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {includedFree.length > 0 && (
              <div data-testid="extras-included-free" style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '10px 12px', borderRadius: 8, background: 'rgb(21 128 61 / 0.06)', border: '1px solid rgb(21 128 61 / 0.25)' }}>
                <span style={{ fontSize: 12, fontWeight: 600, color: '#15803d', textTransform: 'uppercase', letterSpacing: 0.4 }}>{t('request.includedEveryRental')}</span>
                {[includedFree.filter((x) => !(x.default_selected || x.required)), includedFree.filter((x) => x.default_selected || x.required)].map((list, gi) => list.length > 0 && (
                  <div key={gi} data-testid={gi ? 'included-free-prepare' : 'included-free-plain'} style={{ display: 'flex', flexDirection: 'column', gap: 6, ...(gi ? { marginTop: 4, paddingTop: 8, borderTop: '1px solid rgb(21 128 61 / 0.2)' } : {}) }}>
                    {/* Kevin 2026-12-26: items set to start ticked are grouped together: ticked = we prepare it. */}
                    {gi === 1 && <span style={{ fontSize: 13, color: '#374151' }}>{t('request.includedPrepare')}</span>}
                    <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {list.map((x) => {
                    const desc = localName(x.description_i18n ?? null, locale)
                    const tickable = gi === 1
                    return (
                      <li key={x.catalog_extra_id} data-testid={`included-free-${x.catalog_extra_id}`} data-tickable={tickable ? 'true' : 'false'} style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 14 }}>
                        {!tickable && <span aria-hidden="true" style={{ color: '#15803d', fontWeight: 700, width: 18, textAlign: 'center' }}>✓</span>}
                        {x.photo_path && thumb(`x:${x.catalog_extra_id}`, x.photo_path, 40, `included-free-photo-${x.catalog_extra_id}`, 'contain')}
                        <span style={{ flex: 1, minWidth: 0 }}>
                          {tickable ? <label htmlFor={`wf-incfree-${x.catalog_extra_id}`} style={{ cursor: x.required ? 'default' : 'pointer' }}>{extraNames[x.catalog_extra_id]}</label> : extraNames[x.catalog_extra_id]}
                          {desc && <span style={{ display: 'block', fontSize: 12, color: '#666', whiteSpace: 'pre-line' }}>{desc}</span>}
                          {x.photo_path && bigPhoto(`x:${x.catalog_extra_id}`, x.photo_path)}
                        </span>
                        {tickable && <input id={`wf-incfree-${x.catalog_extra_id}`} data-testid={`included-free-tick-${x.catalog_extra_id}`} type="checkbox"
                          checked={(extras[x.catalog_extra_id] ?? 0) > 0} disabled={!!x.required}
                          onChange={(e) => setExtra(x.catalog_extra_id, e.target.checked ? 1 : 0)}
                          style={{ width: 18, height: 18, margin: 0, accentColor: '#15803d', flex: '0 0 auto' }} />}
                      </li>
                    )
                  })}
                    </ul>
                  </div>
                ))}
              </div>
            )}
            {extraGroups.map(g => (
              <div key={g.id ?? 'none'} style={{ display: 'flex', flexDirection: 'column', gap: 8 }} data-testid={`extra-group-${g.id ?? 'none'}`}>
                {g.name && <span style={{ fontSize: 12, fontWeight: 600, color: '#666', textTransform: 'uppercase', letterSpacing: 0.4 }}>{g.name}</span>}
                {g.items.map(x => {
                  const desc = localName(x.description_i18n ?? null, locale)
                  const tick = x.per_person || x.required || x.max_quantity <= 1
                  const blocked = blockedNote(x)
                  const inc = coveredBy[x.catalog_extra_id] ?? 0
                  return (
                    <div key={x.catalog_extra_id} data-testid={`extra-row-${x.catalog_extra_id}`}
                      data-unavailable={extraOut(x.catalog_extra_id) ? 'true' : 'false'} data-full={extraFull(x.catalog_extra_id) ? 'true' : 'false'}
                      data-blocked={blocked ? 'true' : 'false'} data-included={inc > 0 ? String(inc) : undefined}
                      style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, opacity: blocked ? 0.6 : 1 }}>
                      {x.photo_path && thumb(`x:${x.catalog_extra_id}`, x.photo_path, 56, `extra-photo-${x.catalog_extra_id}`)}
                      <label htmlFor={`wf-extra-${x.catalog_extra_id}`} style={{ fontSize: 14, flex: 1, minWidth: 0 }}>
                        {extraNames[x.catalog_extra_id]}
                        {extraPriceShown(x) && <span data-testid={`extra-price-${x.catalog_extra_id}`} style={{ fontSize: 13, color: '#374151' }}> · {extraPriceShown(x)}</span>}
                        {x.per_person && <span style={{ fontSize: 12, color: '#666' }}> · {t('request.perGuest')}</span>}
                        {desc && <span style={{ display: 'block', fontSize: 12, color: '#666', whiteSpace: 'pre-line' }}>{desc}</span>}
                        {x.photo_path && bigPhoto(`x:${x.catalog_extra_id}`, x.photo_path)}
                        {gallery(`gx:${x.catalog_extra_id}`, x.gallery, `extra-gallery-${x.catalog_extra_id}`)}
                        {inc > 0 && chosenPackageRow && (
                          <span data-testid={`extra-included-${x.catalog_extra_id}`} style={{ display: 'block', fontSize: 12, color: '#15803d', fontWeight: 600 }}>
                            {t('request.includedIn', { name: localName(chosenPackageRow.name_i18n, locale) })}
                          </span>
                        )}
                        {x.needs_approval && !freeOnRequest(x) && <span data-testid="extra-on-request" style={{ display: 'block', fontSize: 12, color: '#666' }}>{t('request.rules.onRequest')}</span>}
                        {blocked && <span data-testid="extra-blocked-note" style={{ display: 'block', fontSize: 12, color: '#b45309' }}>{blocked}</span>}
                        {(extraOut(x.catalog_extra_id) || (extraFull(x.catalog_extra_id) && !(chosenExtras[x.catalog_extra_id] > 0))) && unavailableNote}
                      </label>
                      {tick ? (
                        <input
                          id={`wf-extra-${x.catalog_extra_id}`}
                          data-testid={`extra-qty-${x.catalog_extra_id}`}
                          type="checkbox" disabled={x.required || inc > 0 || !!blocked || (extraFull(x.catalog_extra_id) && !(chosenExtras[x.catalog_extra_id] > 0))}
                          checked={x.required || inc > 0 || (extras[x.catalog_extra_id] ?? 0) > 0}
                          onChange={e => setExtra(x.catalog_extra_id, e.target.checked ? 1 : 0)}
                          style={{ width: 18, height: 18 }}
                        />
                      ) : (
                        <input
                          id={`wf-extra-${x.catalog_extra_id}`}
                          data-testid={`extra-qty-${x.catalog_extra_id}`}
                          type="number" inputMode="numeric" min={inc} disabled={!!blocked}
                          max={extraFull(x.catalog_extra_id) ? Math.max(inc, extras[x.catalog_extra_id] ?? 0) : Math.max(inc, x.max_quantity)}
                          value={Math.max(inc, extras[x.catalog_extra_id] ?? 0)}
                          onChange={e => {
                            const cap = extraFull(x.catalog_extra_id) ? Math.max(inc, extras[x.catalog_extra_id] ?? 0) : Math.max(inc, x.max_quantity)
                            const n = Math.max(inc, Math.min(cap, Math.floor(Number(e.target.value) || 0)))
                            setExtra(x.catalog_extra_id, n)
                          }}
                          style={{ ...INPUT_STYLE, width: 72, textAlign: 'center' }}
                        />
                      )}
                    </div>
                  )
                })}
              </div>
            ))}
            {shownPkgParts.map(({ id, pkg }) => {
              const included = chosenPackage === pkg.id && !chosenSkip.includes(id)
              const ph = partPhoto(id)
              const pkgName = localName(pkg.name_i18n, locale)
              return (
                // Kevin 2026-12-25: without its package the item is greyed out ("Only in …"), not a
                // tick that silently picks the package.
                <div key={id} data-testid={`extra-pkgpart-row-${id}`} data-included={included ? 'true' : 'false'}
                  style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, opacity: included ? 1 : 0.6 }}>
                  {ph && thumb(`xp:${id}`, ph, 56, `extra-pkgpart-photo-${id}`)}
                  <label htmlFor={`wf-pkgpart-${id}`} style={{ fontSize: 14, flex: 1, minWidth: 0 }}>
                    {extraName(id)}
                    {ph && bigPhoto(`xp:${id}`, ph)}
                    <span data-testid={`extra-pkgpart-note-${id}`} style={{ display: 'block', fontSize: 12, color: included ? '#15803d' : '#666', fontWeight: included ? 600 : 400 }}>
                      {included ? t('request.includedIn', { name: pkgName }) : t('request.onlyIn', { name: pkgName })}
                    </span>
                  </label>
                  <input id={`wf-pkgpart-${id}`} data-testid={`extra-pkgpart-${id}`} type="checkbox"
                    checked={included} disabled readOnly aria-disabled="true"
                    style={{ width: 18, height: 18 }} />
                </div>
              )
            })}
          </div>
        </fieldset>
      )}
      {inlineTotal('extras')}
      </section>
      )}

      <section style={stepBox} data-testid="wf-section-details">
      {stepHead('details')}
      {/* 216: first name and surname (e-mails greet "Dobrý deň, p. {surname}," in SK/CS). */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12 }}>
        <div style={{ minWidth: 0 }}>
          <label htmlFor="wf-name" style={LABEL_STYLE}>{t('request.firstName')} <span style={{ color: '#ef4444' }}>*</span></label>
          <input id="wf-name" data-testid="wf-first-name" type="text" value={name} onChange={e => setName(e.target.value)} maxLength={200}
            style={INPUT_STYLE} required autoComplete="given-name" />
        </div>
        <div style={{ minWidth: 0 }}>
          <label htmlFor="wf-last-name" style={LABEL_STYLE}>{t('request.lastName')} <span style={{ color: '#ef4444' }}>*</span></label>
          <input id="wf-last-name" data-testid="wf-last-name" type="text" value={lastName} onChange={e => setLastName(e.target.value)} maxLength={200}
            style={INPUT_STYLE} required autoComplete="family-name" />
        </div>
      </div>

      <div>
        <label htmlFor="wf-email" style={LABEL_STYLE}>{t('enquiry.emailLabel')} <span style={{ color: '#ef4444' }}>*</span></label>
        <input id="wf-email" type="email" value={email} onChange={e => setEmail(e.target.value)} placeholder={t('enquiry.emailPlaceholder')}
          style={INPUT_STYLE} required autoComplete="email" />
      </div>

      {/* 216: phone with country code (required) and the WhatsApp answer. */}
      <div>
        <label htmlFor="wf-phone" style={LABEL_STYLE}>{t('request.phoneLabel')} <span style={{ color: '#dc2626' }}>*</span></label>
        <input id="wf-phone" data-testid="wf-phone" type="tel" value={phone} onChange={e => setPhone(e.target.value)} placeholder="+421 900 123 456"
          style={INPUT_STYLE} required autoComplete="tel" inputMode="tel" aria-describedby="wf-phone-help"
          aria-invalid={phone.trim() !== '' && !cleanPhone(phone)} />
        <span id="wf-phone-help" data-testid="wf-phone-help" style={{ display: 'block', fontSize: 12, marginTop: 4, color: phone.trim() !== '' && !cleanPhone(phone) ? '#b91c1c' : '#6b7280' }}>
          {t('request.phoneHelp')}
        </span>
      </div>
      <label htmlFor="wf-whatsapp" style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: '#374151', cursor: 'pointer' }}>
        <input id="wf-whatsapp" data-testid="wf-whatsapp" type="checkbox" checked={whatsapp} onChange={e => setWhatsapp(e.target.checked)} />
        {t('request.whatsapp')}
      </label>

      <label htmlFor="wf-for-company" style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: '#374151', cursor: 'pointer' }}>
        <input id="wf-for-company" type="checkbox" data-testid="wf-for-company" checked={forCompany} onChange={e => setForCompany(e.target.checked)} />
        {t('request.company.tick')}
      </label>
      {forCompany && (
        <div data-testid="wf-company" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 10 }}>
          <div style={{ gridColumn: '1 / -1' }}>
            <label htmlFor="wf-company-name" style={LABEL_STYLE}>{t('request.company.name')} <span style={{ color: '#ef4444' }}>*</span></label>
            <div style={{ position: 'relative' }}>
              <input id="wf-company-name" data-testid="wf-company-name" type="text" value={company.name} maxLength={200} autoComplete="off"
                role="combobox" aria-expanded={coOpen && coHits.length > 0} aria-controls="wf-company-hits" aria-autocomplete="list"
                aria-activedescendant={coActive >= 0 ? `wf-company-hit-${coActive}` : undefined}
                onChange={e => { coPicked.current = ''; setIcoState(''); setCompany(c => ({ ...c, name: e.target.value })); setCoOpen(true) }}
                onFocus={() => setCoOpen(true)}
                onBlur={() => setTimeout(() => setCoOpen(false), 150)}
                onKeyDown={(e) => {
                  if (!coOpen || coHits.length === 0) return
                  if (e.key === 'ArrowDown') { e.preventDefault(); setCoActive(i => Math.min(coHits.length - 1, i + 1)) }
                  else if (e.key === 'ArrowUp') { e.preventDefault(); setCoActive(i => Math.max(0, i - 1)) }
                  else if (e.key === 'Enter' && coActive >= 0) { e.preventDefault(); pickCompany(coHits[coActive]) }
                  else if (e.key === 'Escape') setCoOpen(false)
                }}
                style={INPUT_STYLE} />
              {coOpen && coHits.length > 0 && (
                <ul id="wf-company-hits" role="listbox" data-testid="wf-company-hits" style={{ position: 'absolute', zIndex: 20, left: 0, right: 0, top: '100%', margin: '4px 0 0', padding: 4, listStyle: 'none',
                  background: '#fff', border: '1px solid #d1d5db', borderRadius: 8, boxShadow: '0 6px 20px rgb(0 0 0 / 0.12)', maxHeight: 300, overflowY: 'auto' }}>
                  {coHits.map((c, i) => (
                    <li key={c.ico} id={`wf-company-hit-${i}`} role="option" aria-selected={i === coActive} data-testid="wf-company-hit"
                      onMouseDown={(e) => { e.preventDefault(); pickCompany(c) }}
                      style={{ padding: '10px 10px', minHeight: 44, borderRadius: 6, cursor: 'pointer', background: i === coActive ? '#f3f4f6' : 'transparent', fontSize: 14 }}>
                      <span style={{ display: 'block', fontWeight: 600, color: '#111827' }}>{c.name}</span>
                      <span style={{ display: 'block', fontSize: 12, color: '#6b7280' }}>{tAddr('companyHitLine', { ico: c.ico, city: c.city || c.country })}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <span style={{ display: 'block', fontSize: 12, marginTop: 4, color: '#6b7280' }}>{tAddr('companySearchHelp')}</span>
          </div>
          {(['ico', 'dic', 'ic_dph'] as const).map((k) => (
            <div key={k} style={{ minWidth: 0 }}>
              <label htmlFor={`wf-company-${k}`} style={LABEL_STYLE}>{t(`request.company.${k}`)}</label>
              <input id={`wf-company-${k}`} data-testid={`wf-company-${k}`} type="text" value={company[k]} maxLength={20}
                onChange={e => setCompany(c => ({ ...c, [k]: e.target.value }))} style={INPUT_STYLE} />
            </div>
          ))}
          {/* 218: name and registered address from the business register (2026-12-26: by name or a full IČO, no button). */}
          <div style={{ gridColumn: '1 / -1', display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            {icoState === 'finding' && <span data-testid="wf-company-finding" style={{ fontSize: 12, color: '#6b7280' }}>{tAddr('companyFinding')}</span>}
            {icoState && icoState !== 'finding' && (
              <span data-testid="wf-company-find-status" data-state={icoState} aria-live="polite"
                style={{ fontSize: 12, color: icoState === 'found' ? '#15803d' : '#b91c1c' }}>
                {tAddr(icoState === 'found' ? 'companyFound' : icoState === 'invalid' ? 'icoInvalid' : 'companyNotFound')}
              </span>
            )}
          </div>
        </div>
      )}

      <AddressFields value={address} onChange={setAddress} phone={phone} required company={forCompany} testIdPrefix="wf-address"
        inputStyle={INPUT_STYLE} labelStyle={LABEL_STYLE} headingStyle={{ fontSize: 14, color: '#111827' }} />

      {showContact || message ? (
        <>
          <div>
            <label htmlFor="wf-message" style={LABEL_STYLE}>{t('enquiry.messageLabel')}</label>
            <textarea id="wf-message" value={message} onChange={e => setMessage(e.target.value)} placeholder={t('enquiry.messagePlaceholder')}
              rows={3} style={{ ...INPUT_STYLE, resize: 'vertical', lineHeight: 1.5 }} />
          </div>
        </>
      ) : (
        <button type="button" className="wf-tap" data-testid="wf-add-contact" onClick={() => setShowContact(true)}
          style={{ alignSelf: 'flex-start', background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontSize: 13, color: 'rgb(var(--wt-brand-text))', textDecoration: 'underline', fontFamily: 'inherit' }}>
          {t('request.addContact')}
        </button>
      )}

      {/* Honeypot: hidden from people and screen readers; bots tend to fill it in. */}
      <div aria-hidden="true" style={{ position: 'absolute', left: -10000, top: 'auto', width: 1, height: 1, overflow: 'hidden' }}>
        <label htmlFor="wf-website">Website</label>
        <input id="wf-website" name="website" type="text" tabIndex={-1} autoComplete="off" value={website} onChange={e => setWebsite(e.target.value)} />
      </div>

      {options.terms && (
        <label htmlFor="wf-terms" data-testid="terms-label" style={{ display: 'flex', alignItems: 'flex-start', gap: 8, fontSize: 13, color: '#374151', cursor: 'pointer' }}>
          <input id="wf-terms" type="checkbox" data-testid="terms-accept" checked={termsAccepted}
            onChange={e => setTermsAccepted(e.target.checked)} style={{ marginTop: 2 }} />
          <span>
            {t.rich('request.terms.accept', {
              link: (chunks) => (
                <a href={termsPublicUrl(options.terms!.storage_path)} target="_blank" rel="noopener noreferrer"
                  data-testid="terms-link" style={{ color: 'rgb(var(--wt-brand-text))', textDecoration: 'underline' }}>{chunks}</a>
              ),
            })}
            {' '}<span style={{ color: '#ef4444' }}>*</span>
          </span>
        </label>
      )}
      {options.privacy_url && (
        <p data-testid="privacy-note" style={{ margin: 0, fontSize: 13, color: '#374151' }}>
          {t.rich('request.terms.privacy', {
            link: (chunks) => (
              <a href={options.privacy_url!} target="_blank" rel="noopener noreferrer"
                data-testid="privacy-link" style={{ color: 'rgb(var(--wt-brand-text))', textDecoration: 'underline' }}>{chunks}</a>
            ),
          })}
        </p>
      )}
      </section>

      </div>

      <aside className="wf-summary" data-testid="wf-summary">
      {pricing?.hasCodes && (
        <div data-testid="wf-code" data-state={codeDiscount ? (codeWins ? 'applied' : 'not_better') : codeState || 'empty'}>
          <label htmlFor="wf-code-input" style={LABEL_STYLE}>{t('request.code.label')}</label>
          <div style={{ display: 'flex', gap: 8 }}>
            <input id="wf-code-input" data-testid="wf-code-input" type="text" value={codeInput} maxLength={30} autoComplete="off"
              onChange={(e) => { setCodeInput(e.target.value); if (codeState === 'invalid' || codeState === 'limited') setCodeState('') }}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); applyCode() } }}
              disabled={!!codeDiscount} style={{ ...INPUT_STYLE, textTransform: 'uppercase' }} />
            {codeDiscount ? (
              <button type="button" data-testid="wf-code-remove" onClick={() => { setCodeDiscount(null); setCodeInput('') }}
                style={{ padding: '8px 12px', fontSize: 13, border: '1px solid #d1d5db', borderRadius: 6, background: '#fff', cursor: 'pointer', whiteSpace: 'nowrap' }}>
                {t('request.code.remove')}
              </button>
            ) : (
              <button type="button" data-testid="wf-code-apply" onClick={applyCode} disabled={!codeInput.trim() || codeState === 'checking'}
                style={{ padding: '8px 12px', fontSize: 13, border: '1px solid #d1d5db', borderRadius: 6, background: '#fff', cursor: 'pointer', whiteSpace: 'nowrap' }}>
                {t('request.code.apply')}
              </button>
            )}
          </div>
          {(codeState === 'invalid' || codeState === 'limited') && (
            <p data-testid="wf-code-msg" style={{ margin: '4px 0 0', fontSize: 12, color: '#b91c1c' }}>{t(codeState === 'limited' ? 'request.code.limited' : 'request.code.invalid')}</p>
          )}
          {codeDiscount && (
            <p data-testid="wf-code-msg" data-miss={codeMiss ?? undefined} style={{ margin: '4px 0 0', fontSize: 12, color: codeWins ? '#15803d' : codeMissText ? '#b45309' : '#6b7280' }}>
              {codeWins ? t('request.code.applied', { name: codeDiscount.name }) : codeMissText ?? t('request.code.notBetter')}
            </p>
          )}
          {codeDiscount && codePart && (
            <p data-testid="wf-code-part" data-inside={codePart.inside} data-total={codePart.total} style={{ margin: '4px 0 0', fontSize: 12, color: '#b45309' }}>
              {t('request.code.part', { inside: codePart.inside, total: codePart.total, unit: pricing?.unit ?? 'night', seasons: (codeDiscount.season_names ?? []).join(', ') })}
            </p>
          )}
        </div>
      )}

      {options.vouchers && (
        <div data-testid="wf-voucher" data-state={voucher ? 'applied' : voucherState || 'empty'}>
          <label htmlFor="wf-voucher-input" style={LABEL_STYLE}>{t('request.voucher.label')}</label>
          <div style={{ display: 'flex', gap: 8 }}>
            <input id="wf-voucher-input" data-testid="wf-voucher-input" type="text" value={voucherInput} maxLength={12} autoComplete="off"
              placeholder="ABCD-1234"
              onChange={(e) => { setVoucherInput(e.target.value); if (voucherState === 'invalid' || voucherState === 'limited') setVoucherState('') }}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); applyVoucher() } }}
              disabled={!!voucher} style={{ ...INPUT_STYLE, textTransform: 'uppercase' }} />
            {voucher ? (
              <button type="button" data-testid="wf-voucher-remove" onClick={() => { setVoucher(null); setVoucherInput('') }}
                style={{ padding: '8px 12px', fontSize: 13, border: '1px solid #d1d5db', borderRadius: 6, background: '#fff', cursor: 'pointer', whiteSpace: 'nowrap' }}>
                {t('request.code.remove')}
              </button>
            ) : (
              <button type="button" data-testid="wf-voucher-apply" onClick={applyVoucher} disabled={!voucherInput.trim() || voucherState === 'checking'}
                style={{ padding: '8px 12px', fontSize: 13, border: '1px solid #d1d5db', borderRadius: 6, background: '#fff', cursor: 'pointer', whiteSpace: 'nowrap' }}>
                {t('request.code.apply')}
              </button>
            )}
          </div>
          {(voucherState === 'invalid' || voucherState === 'limited') && (
            <p data-testid="wf-voucher-msg" style={{ margin: '4px 0 0', fontSize: 12, color: '#b91c1c' }}>{t(voucherState === 'limited' ? 'request.code.limited' : 'request.voucher.invalid')}</p>
          )}
          {voucher && (
            <p data-testid="wf-voucher-msg" style={{ margin: '4px 0 0', fontSize: 12, color: '#15803d' }}>
              {t('request.voucher.applied', { amount: new Intl.NumberFormat(locale, { style: 'currency', currency: voucher.currency }).format(voucher.amount) })}
            </p>
          )}
        </div>
      )}

      {datesTaken ? (
        <p data-testid="wf-dates-taken" role="alert" style={{ margin: 0, fontSize: 13, color: '#b91c1c', background: '#fef2f2', borderRadius: 6, padding: '8px 10px' }}>
          {t('request.errors.dates_taken')}
        </p>
      ) : <WidgetQuote pricing={quotePricing} vehicleId={vehicleId} pickupDate={pickupDate} returnDate={returnDate}
        extras={chosenExtras} packageId={chosenPackage || null} extraNames={extraNames} included={packagePartsInQuote}
        adults={nAdults || null} childCount={nChildren} packageSkip={chosenSkip} />}

      {pickupDate && isPayInFull(today, pickupDate, options.pay_in_full_days) && (
        <p data-testid="wf-pay-in-full" style={{ margin: 0, fontSize: 13, color: '#374151', background: '#f3f4f6', borderRadius: 6, padding: '8px 10px' }}>
          {t('request.payInFull')}
        </p>
      )}

      {error && (
        <div role="alert" data-testid="request-error" style={{
          padding: '8px 12px', background: 'rgb(239 68 68 / 0.08)', border: '1px solid rgb(239 68 68 / 0.35)',
          borderRadius: 6, fontSize: 13, color: '#b91c1c',
        }}>
          {error}
        </div>
      )}

      <div>
        <button type="submit" disabled={submitting || cannotSend} data-testid="request-submit" style={{
          padding: '10px 24px', fontSize: 14, fontWeight: 600, color: 'rgb(var(--wt-on-brand))',
          // Dates not available or too short: plainly grey and inactive, not the live brand colour.
          background: cannotSend ? '#d1d5db' : submitting ? `rgb(${brandRgb} / 0.60)` : `rgb(${brandRgb})`,
          ...(cannotSend ? { color: '#6b7280' } : {}),
          border: 'none', borderRadius: 6, cursor: submitting || cannotSend ? 'not-allowed' : 'pointer', fontFamily: 'inherit',
        }}>
          {submitting ? t('request.submitting') : instantOn ? t('instant.bookNow') : t('request.submit')}
        </button>
      </div>
      <button type="button" className="wf-tap" data-testid="wf-back-to-dates" onClick={() => scrollToTestId('widget-root')} style={{ ...linkBtn, alignSelf: 'flex-start' }}>
        ↑ {t('request.backToDates')}
      </button>
      {standalone && liveTotal && !quoteInView && (
        <button type="button" data-testid="wf-float-total" onClick={() => scrollToTestId('widget-quote')} style={{
          position: 'fixed', left: 12, right: 12, bottom: 'calc(12px + env(safe-area-inset-bottom))', zIndex: 40, maxWidth: 560, margin: '0 auto',
          display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, minHeight: 48, padding: '10px 16px',
          border: 'none', borderRadius: 10, background: `rgb(${brandRgb})`, color: 'rgb(var(--wt-on-brand))', fontSize: 15, fontWeight: 600,
          boxShadow: '0 4px 16px rgb(0 0 0 / 0.18)', cursor: 'pointer', fontFamily: 'inherit' }}>
          <span>{t('request.inlineTotal', { amount: liveTotal })}</span>
          <span style={{ fontSize: 13 }}>{t('request.seeDetails')} ↓</span>
        </button>
      )}
      {standalone && scrolledFar && (
        <button type="button" data-testid="wf-back-to-top" aria-label={t('request.backToTop')} title={t('request.backToTop')} onClick={() => scrollToTestId('widget-root')} style={{
          position: 'fixed', right: 16, bottom: liveTotal && !quoteInView ? 'calc(72px + env(safe-area-inset-bottom))' : 'calc(16px + env(safe-area-inset-bottom))', zIndex: 41,
          width: 44, height: 44, borderRadius: 22, border: '1px solid #d1d5db', background: '#fff', color: '#282828', fontSize: 20, lineHeight: 1,
          boxShadow: '0 2px 10px rgb(0 0 0 / 0.15)', cursor: 'pointer', fontFamily: 'inherit' }}>
          ↑
        </button>
      )}
      {instantOn && instantQuote?.ok && (
        <p data-testid="instant-deposit" data-amount={instantDeposit.toFixed(2)} style={{ margin: 0, fontSize: 13, color: '#374151' }}>
          {instantDeposit >= instantQuote.total
            ? t('instant.depositAll', { amount: formatMoney(instantDeposit, instantQuote.currency, locale) })
            : t('instant.deposit', { amount: formatMoney(instantDeposit, instantQuote.currency, locale), rest: formatMoney(Math.round((instantQuote.total - instantDeposit) * 100) / 100, instantQuote.currency, locale) })}
        </p>
      )}
      </aside>
    </form>
  )
}
