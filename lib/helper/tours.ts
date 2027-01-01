// Page helper (migration 186, Kevin 2026-12-14): a red arrow hops between the parts of a page with
// a one-line tip ("Explain more" shows the longer text). One tour per page; each stop points at an
// element by CSS selector. Stops whose element isn't on screen (another tab, no rights, nothing yet)
// are skipped. Texts live in messages under helper.tours.<tour>.<stop>.tip / .more.
// H1: the setup-guide pages. H2: the daily pages (Operations, Bookings, a booking, Requests, Reports).
// Settings audit fix 10 (2026-12-23): Customers, a van, My availability, Team, Add-on settings, Notifications,
// Guest messages, Billing and New booking.

export type TourStop = { key: string; target: string }
export type Tour = { id: string; path: RegExp; stops: TourStop[] }

const tid = (id: string) => `[data-testid="${id}"]`

export const TOURS: Tour[] = [
  {
    id: 'setup', path: /^\/staff\/setup\/?$/, stops: [
      { key: 'progress', target: tid('guide-progress') },
      { key: 'todo', target: tid('guide-todo') },
      { key: 'later', target: tid('guide-later') },
    ],
  },
  {
    id: 'company', path: /^\/staff\/company\/?$/, stops: [
      { key: 'tabs', target: tid('company-tabs') },
      { key: 'fields', target: tid('company-form-fields') },
      { key: 'save', target: tid('company-save-bar') },
    ],
  },
  {
    id: 'pricing', path: /^\/staff\/pricing\/?$/, stops: [
      { key: 'tabs', target: tid('pricing-tabs') },
      { key: 'unit', target: tid('price-unit') },
      { key: 'prices', target: tid('vehicle-prices-cards') },
      { key: 'save', target: tid('save-prices') },
      { key: 'extras', target: tid('extras-order') },
      { key: 'deposit', target: tid('deposit-km') },
    ],
  },
  {
    id: 'vehicles', path: /^\/staff\/vehicles\/?$/, stops: [
      { key: 'tabs', target: '[data-testid^="vehicles-tab-"]' },
      { key: 'add', target: 'a[href$="/staff/vehicles/new"]' },
      { key: 'row', target: '[data-testid^="vehicle-row-"]' },
    ],
  },
  {
    id: 'guest', path: /^\/staff\/guest-content\/?$/, stops: [
      { key: 'tabs', target: tid('guest-content-tabs') },
      { key: 'placeholders', target: tid('placeholder-legend') },
      { key: 'save', target: 'form button[type="submit"]' },
    ],
  },
  {
    id: 'terms', path: /^\/staff\/settings\/terms\/?$/, stops: [
      { key: 'documents', target: tid('terms-documents') },
      { key: 'versions', target: tid('terms-versions') },
      { key: 'contracts', target: tid('contracts-section') },
    ],
  },
  {
    id: 'checklists', path: /^\/staff\/checklists\/templates\/?$/, stops: [
      { key: 'walkthrough', target: `${tid('checklists-walkthrough-open')}, ${tid('checklists-walkthrough')}` },
    ],
  },
  // ── H2: daily pages ──
  {
    id: 'operations', path: /^\/staff\/operations\/?$/, stops: [
      { key: 'today', target: '#ops-today' }, // Today list (usability audit 2026-12-31)
      { key: 'nextUp', target: '#ops-section-next-up' },
      { key: 'attention', target: '#ops-section-attention' },
      { key: 'reminders', target: '#ops-section-reminders' },
      { key: 'onRent', target: '#ops-section-on-rent' },
      { key: 'timeline', target: '#ops-section-timeline' },
      { key: 'arrange', target: tid('ops-arrange') },
    ],
  },
  {
    id: 'bookings', path: /^\/staff\/bookings\/?$/, stops: [
      { key: 'add', target: 'a[href$="/staff/bookings/new"]' },
      { key: 'import', target: 'a[href$="/staff/bookings/import"]' },
      { key: 'timeline', target: tid('timeline-scroll') },
    ],
  },
  {
    id: 'booking', path: /^\/staff\/bookings\/[0-9a-f-]{36}\/?$/, stops: [
      { key: 'actions', target: tid('booking-actions') },
      { key: 'checklists', target: '#booking-checklists' },
      { key: 'contract', target: '#booking-contract' },
      { key: 'renter', target: '#booking-renter' },
      { key: 'more', target: tid('booking-more-toggle') },
    ],
  },
  {
    id: 'requests', path: /^\/staff\/requests\/?$/, stops: [
      { key: 'tabs', target: '[data-testid^="requests-tab-"]' },
      { key: 'card', target: '[data-testid^="request-card-"]' },
    ],
  },
  {
    id: 'reports', path: /^\/staff\/reports\/?$/, stops: [
      { key: 'earnings', target: tid('earnings-report') },
      { key: 'occupancy', target: tid('occupancy-report') },
      { key: 'payments', target: tid('payments-tools') },
      { key: 'vouchers', target: tid('vouchers-report') },
    ],
  },
  {
    id: 'customers', path: /^\/staff\/customers\/?$/, stops: [
      { key: 'filters', target: tid('customers-filters') },
      { key: 'card', target: '[data-testid^="customer-card-"]' },
      { key: 'offer', target: tid('offer-start') },
      { key: 'import', target: tid('customers-more') }, // Import sits under "⋯" (quick tidy 2026-12-31)
    ],
  },
  {
    id: 'vehicle', path: /^\/staff\/vehicles\/[0-9a-f-]{36}\/?$/, stops: [
      { key: 'status', target: tid('vehicle-detail-status') },
      { key: 'edit', target: 'a[href*="/staff/vehicles/"][href$="/edit"]' },
      { key: 'compliance', target: '#compliance' },
      { key: 'issues', target: '#issues' },
      { key: 'calendar', target: tid('ical-export') },
    ],
  },
  {
    // Time off has its own page (Cowork staff plan, 2027-01-01).
    id: 'availability', path: /^\/staff\/time-off\/?$/, stops: [
      { key: 'form', target: tid('avail-form') },
      { key: 'mine', target: tid('avail-mine') },
      { key: 'month', target: tid('avail-month') },
    ],
  },
  {
    id: 'team', path: /^\/staff\/team\/?$/, stops: [
      { key: 'add', target: 'a[href$="/staff/team/new"]' },
      { key: 'approval', target: '#time-off-approval' },
      { key: 'availability', target: tid('team-availability-link') },
    ],
  },
  {
    id: 'addons', path: /^\/staff\/addons\/?$/, stops: [
      { key: 'widget', target: '#addons-widget' },
      { key: 'embed', target: '#addons-embed' },
      { key: 'rules', target: '#addons-booking-rules' },
      { key: 'review', target: '#addons-review' },
    ],
  },
  {
    id: 'notifications', path: /^\/staff\/settings\/notifications\/?$/, stops: [
      { key: 'device', target: '#notifications-device' },
      { key: 'my', target: '#notifications-my' },
      { key: 'quiet', target: '#notifications-quiet' },
      { key: 'company', target: '#notifications-company' },
    ],
  },
  {
    id: 'messages', path: /^\/staff\/settings\/messages\/?$/, stops: [
      { key: 'sender', target: '#email-sender' },
      { key: 'langs', target: tid('gm-langs') },
      { key: 'row', target: '[data-testid^="gm-row-"]' },
    ],
  },
  {
    id: 'billing', path: /^\/staff\/settings\/billing\/?$/, stops: [
      { key: 'plan', target: '#billing-plan' },
      { key: 'addons', target: tid('your-plan-addons') },
      { key: 'invoices', target: '#billing-invoices' },
    ],
  },
  {
    id: 'newBooking', path: /^\/staff\/bookings\/new\/?$/, stops: [
      { key: 'dates', target: '#pickup_at' },
      { key: 'van', target: '#vehicle_id' },
      { key: 'sites', target: tid('booking-new-sites') },
      { key: 'guest', target: '#customer_name' },
      { key: 'submit', target: tid('booking-new-submit') },
    ],
  },
]

/** The tour for a path without the locale ("/en/staff/company" → company). */
export function tourFor(pathname: string | null | undefined): Tour | null {
  const path = (pathname ?? '').replace(/^\/[a-z]{2}(?=\/)/, '')
  return TOURS.find((t) => t.path.test(path)) ?? null
}

/** Starts by itself: helper on and this page's tour not seen yet. */
export function shouldAutoStart(s: { loaded: boolean; enabled: boolean; seen: string[] }, tour: Tour | null): boolean {
  return !!tour && s.loaded && s.enabled && !s.seen.includes(tour.id)
}
