// Settings search (settings audit, 2026-12-23): every staff page and settings section the search
// bar can open. Each entry's title and extra search words live in the messages under
// settingsSearch.items.<id> in all five languages; the place shown under it reuses the menu and tab
// names. The search also matches the English words (en), so "discount" works in every language.
// Generated from one table with all five languages; keep ids in step with the messages.
// path is after /{locale}/staff; hash is the section's id (or a tab name the page understands).
// tests/e2e/flows/settings-search.spec.ts checks that every hash exists in the code.

export type SearchEntry = {
  id: string
  path: string
  hash?: string
  /** Managers and admins only (the page or section is theirs). */
  manager?: boolean
  kind: 'page' | 'setting'
  /** Translation keys of the page (and tab) shown under the title, e.g. "Pricing · Discounts". */
  where: string[]
  /** English title and words, so English search words work in every language. */
  en: string
}

export const SEARCH_ENTRIES: SearchEntry[] = [
  { id: 'operations', path: '/operations', kind: 'page', where: [], en: 'operations today dashboard handovers returns start' },
  { id: 'bookings', path: '/bookings', kind: 'page', where: [], en: 'bookings reservations rentals list' },
  { id: 'newBooking', path: '/bookings/new', kind: 'page', manager: true, where: ['staff.nav.bookings'], en: 'new booking add create reservation' },
  { id: 'importBookings', path: '/bookings/import', kind: 'page', manager: true, where: ['staff.nav.bookings'], en: 'import bookings csv excel upload bookingmood' },
  { id: 'requests', path: '/requests', kind: 'page', where: [], en: 'booking requests widget inbox approve requests' },
  { id: 'vehicles', path: '/vehicles', kind: 'page', where: [], en: 'vehicles vans campers fleet ical calendar' },
  { id: 'customers', path: '/customers', kind: 'page', where: [], en: 'customers clients guests renters contacts' },
  { id: 'availability', path: '/availability', kind: 'page', where: [], en: 'my availability time off holiday leave staff calendar' },
  { id: 'reports', path: '/reports', kind: 'page', manager: true, where: [], en: 'reports earnings finance occupancy revenue' },
  { id: 'checklists', path: '/checklists', kind: 'page', where: [], en: 'vehicle condition checklists handover return inspection' },
  { id: 'checklistTemplates', path: '/checklists/templates', kind: 'page', manager: true, where: ['staff.nav.checklists'], en: 'checklist templates edit checklist items questions' },
  { id: 'setupGuide', path: '/setup', kind: 'page', manager: true, where: [], en: 'setup guide getting started onboarding steps' },
  { id: 'team', path: '/team', kind: 'page', manager: true, where: [], en: 'team staff team invite users roles employees' },
  { id: 'billing', path: '/settings/billing', kind: 'page', manager: true, where: [], en: 'billing subscription plan pay camperflow' },
  { id: 'companyInfo', path: '/company', hash: 'company-info', kind: 'setting', manager: true, where: ['staff.nav.company', 'staffCompany.tabs.company'], en: 'company details name address email ico vat registration map' },
  { id: 'logo', path: '/company', hash: 'company-logo', kind: 'setting', manager: true, where: ['staff.nav.company', 'staffCompany.tabs.company'], en: 'logo upload image brand' },
  { id: 'brandColors', path: '/company', hash: 'brand-colors', kind: 'setting', manager: true, where: ['staff.nav.company', 'staffCompany.tabs.company'], en: 'brand colours colors theme primary' },
  { id: 'pickupReturn', path: '/company', hash: 'pickup-return', kind: 'setting', manager: true, where: ['staff.nav.company', 'staffCompany.tabs.rules'], en: 'pickup and return times time place hours timezone collect drop off' },
  { id: 'locations', path: '/company', hash: 'locations', kind: 'setting', manager: true, where: ['staff.nav.company', 'staffCompany.tabs.rules'], en: 'pickup locations sites places one-way fee' },
  { id: 'guestSlots', path: '/company', hash: 'guest-slots', kind: 'setting', manager: true, where: ['staff.nav.company', 'staffCompany.tabs.rules'], en: 'guest time slots pickup slot return slot choose time' },
  { id: 'driverRequirements', path: '/company', hash: 'driver-requirements', kind: 'setting', manager: true, where: ['staff.nav.company', 'staffCompany.tabs.rules'], en: 'driver requirements age licence license years minimum driver' },
  { id: 'idPhotos', path: '/company', hash: 'id-photos', kind: 'setting', manager: true, where: ['staff.nav.company', 'staffCompany.tabs.rules'], en: 'id photos identity card passport keep delete days' },
  { id: 'emailSender', path: '/settings/messages', hash: 'email-sender', kind: 'setting', manager: true, where: ['guestMessages.title'], en: 'e-mail sender from address own email reply verify' },
  { id: 'payments', path: '/company', hash: 'payments', kind: 'setting', manager: true, where: ['staff.nav.company', 'staffCompany.tabs.payments'], en: 'guest payments iban bank transfer qr invoice pro forma balance card' },
  { id: 'deposit', path: '/company', hash: 'deposit-settings', kind: 'setting', manager: true, where: ['staff.nav.company', 'staffCompany.tabs.payments'], en: 'security deposit deposit amount handover transfer foreign guests return days refund' },
  { id: 'instantBooking', path: '/company', hash: 'instant-booking', kind: 'setting', manager: true, where: ['staff.nav.company', 'staffCompany.tabs.instant'], en: 'instant booking book now without approval' },
  { id: 'reminders', path: '/company', hash: 'reminders', kind: 'setting', manager: true, where: ['staff.nav.company', 'staffCompany.tabs.payments'], en: 'balance payment timing balance due days before pickup pay in full invoice reminder' },
  { id: 'dataExport', path: '/company', hash: 'data-export', kind: 'setting', manager: true, where: ['staff.nav.company', 'staffCompany.tabs.advanced'], en: 'export your data download backup zip' },
  { id: 'recovery', path: '/company', hash: 'recovery', kind: 'setting', manager: true, where: ['staff.nav.company', 'staffCompany.tabs.advanced'], en: 'recovery tools overdue bookings fix close' },
  { id: 'priceUnit', path: '/pricing', hash: 'price-unit-title', kind: 'setting', manager: true, where: ['staff.nav.pricing'], en: 'price per night or day nightly daily unit' },
  { id: 'seasons', path: '/pricing', hash: 'seasons', kind: 'setting', manager: true, where: ['staff.nav.pricing', 'staffPricing.tabs.seasons'], en: 'seasons high low season minimum nights stay dates' },
  { id: 'vehiclePrices', path: '/pricing', hash: 'vehicle-prices', kind: 'setting', manager: true, where: ['staff.nav.pricing', 'staffPricing.tabs.prices'], en: 'vehicle prices price rate per van km' },
  { id: 'fees', path: '/pricing', hash: 'fees', kind: 'setting', manager: true, where: ['staff.nav.pricing', 'staffPricing.tabs.extras'], en: 'fees cleaning fee service charge' },
  { id: 'extras', path: '/pricing', hash: 'extras-catalog', kind: 'setting', manager: true, where: ['staff.nav.pricing', 'staffPricing.tabs.extras'], en: 'extras add-ons equipment bike rack chairs included' },
  { id: 'packages', path: '/pricing', hash: 'packages', kind: 'setting', manager: true, where: ['staff.nav.pricing', 'staffPricing.tabs.extras'], en: 'packages bundle vip insurance package' },
  { id: 'depositKm', path: '/pricing', hash: 'deposit-km', kind: 'setting', manager: true, where: ['staff.nav.pricing', 'staffPricing.tabs.extras'], en: 'deposit and kilometres deposit km mileage limit extra km' },
  { id: 'vanDeposit', path: '/vehicles', kind: 'setting', manager: true, where: ['staff.nav.vehicles'], en: 'van deposit own deposit per vehicle security deposit van edit' },
  { id: 'discounts', path: '/pricing', hash: 'discounts-section', kind: 'setting', manager: true, where: ['staff.nav.pricing', 'staffPricing.tabs.discounts'], en: 'discounts discount code promo long stay early booking last minute' },
  { id: 'discountStack', path: '/pricing', hash: 'discount-stack', kind: 'setting', manager: true, where: ['staff.nav.pricing', 'staffPricing.tabs.discounts'], en: 'discount stacking combine discounts best one' },
  { id: 'rebook', path: '/pricing', hash: 'rebook-settings', kind: 'setting', manager: true, where: ['staff.nav.pricing', 'staffPricing.tabs.discounts'], en: 'rebook discount returning guest loyalty discount' },
  // Usability PR 5: vouchers have their own page; the Google Ads file sits with the widget settings.
  { id: 'vouchers', path: '/vouchers', hash: 'vouchers-settings', kind: 'setting', manager: true, where: ['staff.nav.vouchers'], en: 'gift vouchers voucher gift card present' },
  { id: 'googleAdsExport', path: '/addons', hash: 'google-ads-export', kind: 'setting', manager: true, where: ['staff.nav.addons'], en: 'google ads conversions export upload csv click id gclid' },
  { id: 'pricingGeneral', path: '/pricing', hash: 'pricing-general', kind: 'setting', manager: true, where: ['staff.nav.pricing', 'staffPricing.tabs.rules'], en: 'currency and showing prices currency eur czk pln show prices' },
  { id: 'cancellation', path: '/pricing', hash: 'cancellation', kind: 'setting', manager: true, where: ['staff.nav.pricing', 'staffPricing.tabs.rules'], en: 'cancellation fees cancel refund storno' },
  { id: 'guestContacts', path: '/guest-content', hash: 'contacts', kind: 'setting', manager: true, where: ['staff.nav.guestContent', 'staffGuestContent.tabs.contacts'], en: 'guest contacts and emergency phone whatsapp emergency number' },
  { id: 'guestTrip', path: '/guest-content', hash: 'trip', kind: 'setting', manager: true, where: ['staff.nav.guestContent', 'staffGuestContent.tabs.trip'], en: 'pickup and return info for guests before arrival included items instructions' },
  { id: 'depositReturn', path: '/company', hash: 'deposit-settings', kind: 'setting', manager: true, where: ['staff.nav.company', 'staffCompany.tabs.payments'], en: 'deposit return days refund deposit back days' },
  { id: 'guestGuide', path: '/guest-content', hash: 'guide', kind: 'setting', manager: true, where: ['staff.nav.guestContent', 'staffGuestContent.tabs.guide'], en: 'guide and faq questions help videos rules tips' },
  { id: 'guestFeatures', path: '/guest-content', hash: 'features', kind: 'setting', manager: true, where: ['staff.nav.guestContent', 'staffGuestContent.tabs.features'], en: 'guest features self return photos park4night arrival form' },
  { id: 'guestLanguages', path: '/guest-content', hash: 'languages', kind: 'setting', manager: true, where: ['staff.nav.guestContent', 'staffGuestContent.tabs.languages'], en: 'guest languages translation language order default' },
  { id: 'documents', path: '/settings/terms', hash: 'documents', kind: 'setting', manager: true, where: ['staff.nav.terms'], en: 'your documents upload terms pdf import read documents' },
  { id: 'termsVersions', path: '/settings/terms', hash: 'terms-versions', kind: 'setting', manager: true, where: ['staff.nav.terms'], en: 'terms and conditions t&c tos rental terms publish version' },
  { id: 'privacy', path: '/settings/terms', hash: 'privacy-links', kind: 'setting', manager: true, where: ['staff.nav.terms'], en: 'privacy policy link gdpr privacy' },
  { id: 'contracts', path: '/settings/terms', hash: 'contracts', kind: 'setting', manager: true, where: ['staff.nav.terms'], en: 'contract template rental agreement contract sign' },
  { id: 'lawyer', path: '/settings/terms', hash: 'lawyer', kind: 'setting', manager: true, where: ['staff.nav.terms'], en: 'lawyer review legal check pack' },
  { id: 'guestEmails', path: '/settings/messages', hash: 'messages-email', kind: 'setting', manager: true, where: ['guestMessages.title'], en: 'guest e-mails email templates text confirmation payment request auto send' },
  { id: 'pickupEmail', path: '/settings/messages', hash: 'msg-pickup_reminder', kind: 'setting', manager: true, where: ['guestMessages.title'], en: 'pickup reminder e-mail email before pickup days reminder' },
  { id: 'waPreArrival', path: '/settings/messages', hash: 'msg-wa_pre_arrival', kind: 'setting', manager: true, where: ['guestMessages.title'], en: 'whatsapp before pickup whatsapp message days before pickup arrival reminder' },
  { id: 'waReturnPrep', path: '/settings/messages', hash: 'msg-wa_return_prep', kind: 'setting', manager: true, where: ['guestMessages.title'], en: 'whatsapp before return whatsapp message days before return reminder' },
  { id: 'reviewMessage', path: '/settings/messages', hash: 'msg-wa_review_request', kind: 'setting', manager: true, where: ['guestMessages.title'], en: 'review request message google review link feedback whatsapp after return' },
  { id: 'guestPushTexts', path: '/settings/messages', hash: 'messages-push', kind: 'setting', manager: true, where: ['guestMessages.title'], en: 'guest push messages push notifications on off trip reminders pickup tomorrow return tomorrow' },
  { id: 'pushDevice', path: '/settings/notifications', hash: 'notifications-device', kind: 'setting', where: ['staff.nav.notifications'], en: 'push on this device phone notifications turn on test' },
  { id: 'myNotifications', path: '/settings/notifications', hash: 'notifications-my', kind: 'setting', where: ['staff.nav.notifications'], en: 'my notifications mute alerts push' },
  { id: 'quietHours', path: '/settings/notifications', hash: 'notifications-quiet', kind: 'setting', where: ['staff.nav.notifications'], en: 'quiet hours night do not disturb' },
  { id: 'companyNotifications', path: '/settings/notifications', hash: 'notifications-company', kind: 'setting', manager: true, where: ['staff.nav.notifications'], en: 'who gets which notification company notifications staff alerts audience' },
  { id: 'reviewFunnel', path: '/addons', hash: 'addons-review', kind: 'setting', manager: true, where: ['staff.nav.addons'], en: 'reviews add-on google reviews rating feedback add-on' },
  { id: 'widget', path: '/addons', hash: 'addons-widget', kind: 'setting', manager: true, where: ['staff.nav.addons'], en: 'booking widget website calendar availability' },
  { id: 'widgetEmbed', path: '/addons', hash: 'addons-embed', kind: 'setting', manager: true, where: ['staff.nav.addons'], en: 'widget code for your website embed code iframe link' },
  { id: 'bookingRules', path: '/addons', hash: 'addons-booking-rules', kind: 'setting', manager: true, where: ['staff.nav.addons'], en: 'booking window and minimum stay months ahead minimum nights test link' },
  { id: 'websiteSetup', path: '/addons', hash: 'website-setup', kind: 'setting', manager: true, where: ['staff.nav.addons'], en: 'website setup link webmaster web developer link' },
  { id: 'onlineBooking', path: '/addons', hash: 'addons-online-booking', kind: 'setting', manager: true, where: ['staff.nav.addons'], en: 'online booking request to book add-on' },
  { id: 'plan', path: '/settings/billing', hash: 'billing-plan', kind: 'setting', manager: true, where: ['staff.nav.billing'], en: 'your plan subscription trial price' },
  { id: 'planAddons', path: '/settings/billing', hash: 'your-plan-addons', kind: 'setting', manager: true, where: ['staff.nav.billing'], en: 'buy add-ons digital contracts online booking complete' },
  { id: 'invoices', path: '/settings/billing', hash: 'billing-invoices', kind: 'setting', manager: true, where: ['staff.nav.billing'], en: 'camperflow invoices invoices payment method card' },
  { id: 'bankImport', path: '/reports', hash: 'payments-tools', kind: 'setting', manager: true, where: ['staff.nav.reports'], en: 'bank import and payments export bank statement import export csv received' },
  { id: 'requestHold', path: '/requests', hash: 'request-hold-time', kind: 'setting', manager: true, where: ['staff.nav.requests'], en: 'request hold time hold dates expire request widget' },
  { id: 'timeOffApproval', path: '/team', hash: 'time-off-approval', kind: 'setting', manager: true, where: ['staff.nav.team'], en: 'time off needs approval approve staff holiday leave' },
]

/** Lower case without accents, so "zlava" finds "zľava" and "Zľavy". */
export function normalize(s: string): string {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/ł/g, 'l').replace(/ß/g, 'ss')
}

export type SearchText = { title: string; where: string; words: string; en: string }

/**
 * Entries whose text holds every word typed, best first: title starts with the query, then a
 * title word starts with a query word, then anything else.
 */
export function searchEntries<T extends { entry: SearchEntry; text: SearchText }>(items: T[], query: string, limit = 8): T[] {
  const q = normalize(query.trim())
  if (!q) return []
  const words = q.split(/\s+/).filter(Boolean)
  const scored: { item: T; score: number; i: number }[] = []
  items.forEach((item, i) => {
    const title = normalize(item.text.title)
    const all = normalize(`${item.text.title} ${item.text.where} ${item.text.words} ${item.text.en}`)
    if (!words.every((w) => all.includes(w))) return
    let score = 3
    if (title.startsWith(q)) score = 0
    else if (words.every((w) => title.split(/[^a-z0-9]+/).some((tw) => tw.startsWith(w)))) score = 1
    else if (words.some((w) => title.includes(w))) score = 2
    scored.push({ item, score, i })
  })
  scored.sort((a, b) => a.score - b.score || a.i - b.i)
  return scored.slice(0, limit).map((s) => s.item)
}
