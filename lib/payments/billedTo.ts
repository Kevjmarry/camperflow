// "Billed to / Odberateľ" (2026-12-23): who the pro forma is for, from the booking's renter details
// (booking_renters: filled from the booking request since 218, or by staff at check-in).
// Pure: used by the payment request e-mail, the company's "please issue the tax invoice" e-mail and
// the Guest messages preview. No block when there is nothing beyond the guest's name.

export interface BillingRenter {
  renter_type?: string | null
  full_name?: string | null
  street?: string | null
  postal_code?: string | null
  city?: string | null
  country?: string | null
  company_name?: string | null
  company_ico?: string | null
  company_dic?: string | null
  company_ic_dph?: string | null
}

export interface BillingLabels { ico: string; dic: string; icDph: string }

const s = (v: unknown) => (typeof v === 'string' ? v.trim() : '')

/** The lines of the block (without its heading), or null when there is no address and no company. */
export function billedToLines(r: BillingRenter | null | undefined, fallbackName: string | null, labels: BillingLabels): string[] | null {
  if (!r) return null
  const company = r.renter_type === 'company' && s(r.company_name) !== ''
  const place = [s(r.postal_code), s(r.city)].filter(Boolean).join(' ')
  const address = [s(r.street), place, s(r.country)].filter(Boolean)
  const ids = company
    ? [s(r.company_ico) && `${labels.ico}: ${s(r.company_ico)}`, s(r.company_dic) && `${labels.dic}: ${s(r.company_dic)}`, s(r.company_ic_dph) && `${labels.icDph}: ${s(r.company_ic_dph)}`]
        .filter((l): l is string => !!l)
    : []
  if (address.length === 0 && ids.length === 0 && !company) return null
  const name = company ? s(r.company_name) : s(r.full_name) || s(fallbackName)
  return [name, ...ids, ...address].filter(Boolean)
}
