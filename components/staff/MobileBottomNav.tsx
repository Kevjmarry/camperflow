'use client'

import Link from 'next/link'
import { useParams, usePathname, useRouter } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { Fragment, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { clearOfflinePages } from '@/lib/offline/pagesCache'
import { useTheme } from '@/contexts/ThemeContext'
import { usePendingRequestCount } from './usePendingRequestCount'
import { useCanManage, useStaffKind } from './useCanManage'
import { usePendingTimeOffCount } from './usePendingTimeOffCount'
import TextSizeControl from '@/components/staff/TextSizeControl'

// Paths that are "owned" by the More sheet
const MORE_SECTION_PREFIXES = ['/staff/time-off', '/staff/pay', '/staff/problems', '/staff/checklists', '/staff/team', '/staff/customers', '/staff/company', '/staff/settings', '/staff/addons', '/staff/pricing', '/staff/requests', '/staff/reports', '/staff/vouchers', '/staff/availability', '/staff/setup', '/staff/guest-content']

// Auth/unauthenticated pages where the nav should not appear
const AUTH_PATH_FRAGMENTS = ['/staff/login', '/staff/reset', '/staff/invite']

function OperationsIcon({ active }: { active: boolean }) {
  return (
    <svg width="22" height="22" viewBox="0 0 22 22" fill="none" aria-hidden="true">
      <rect x="2" y="2" width="8" height="8" rx="2" fill={active ? 'rgb(var(--brand))' : 'none'} stroke="currentColor" strokeWidth="1.6"/>
      <rect x="12" y="2" width="8" height="8" rx="2" fill={active ? 'rgb(var(--brand))' : 'none'} stroke="currentColor" strokeWidth="1.6"/>
      <rect x="2" y="12" width="8" height="8" rx="2" fill={active ? 'rgb(var(--brand))' : 'none'} stroke="currentColor" strokeWidth="1.6"/>
      <rect x="12" y="12" width="8" height="8" rx="2" fill={active ? 'rgb(var(--brand))' : 'none'} stroke="currentColor" strokeWidth="1.6"/>
    </svg>
  )
}

function BookingsIcon({ active }: { active: boolean }) {
  return (
    <svg width="22" height="22" viewBox="0 0 22 22" fill="none" aria-hidden="true">
      <rect x="2" y="4" width="18" height="16" rx="2" stroke="currentColor" strokeWidth="1.6"/>
      <path d="M7 2v4M15 2v4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"/>
      <path d="M2 9h18" stroke="currentColor" strokeWidth="1.6"/>
      {active && <rect x="6" y="12" width="4" height="4" rx="1" fill="rgb(var(--brand))"/>}
      {!active && <rect x="6" y="12" width="4" height="4" rx="1" stroke="currentColor" strokeWidth="1.2"/>}
    </svg>
  )
}

function VehiclesIcon({ active }: { active: boolean }) {
  return (
    <svg width="22" height="22" viewBox="0 0 22 22" fill="none" aria-hidden="true">
      <path
        d="M2 13l2.5-5.5A2 2 0 016.3 6.5h9.4a2 2 0 011.8 1l2.5 5.5"
        stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"
        fill={active ? 'rgb(var(--brand) / 0.15)' : 'none'}
      />
      <rect x="1" y="13" width="20" height="5" rx="2" stroke="currentColor" strokeWidth="1.6"
        fill={active ? 'rgb(var(--brand) / 0.15)' : 'none'}
      />
      <circle cx="6" cy="18" r="2" stroke="currentColor" strokeWidth="1.6" fill={active ? 'rgb(var(--brand))' : 'rgb(var(--surface))'}/>
      <circle cx="16" cy="18" r="2" stroke="currentColor" strokeWidth="1.6" fill={active ? 'rgb(var(--brand))' : 'rgb(var(--surface))'}/>
    </svg>
  )
}

function ChecklistsIcon({ active }: { active: boolean }) {
  return (
    <svg width="22" height="22" viewBox="0 0 22 22" fill="none" aria-hidden="true">
      <rect x="3" y="2" width="16" height="18" rx="2" stroke="currentColor" strokeWidth="1.6"
        fill={active ? 'rgb(var(--brand) / 0.1)' : 'none'}
      />
      <path d="M7 8l2 2 4-4" stroke={active ? 'rgb(var(--brand))' : 'currentColor'} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"/>
      <path d="M7 14h8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round"/>
    </svg>
  )
}

function JobsIcon({ active }: { active: boolean }) {
  return (
    <svg width="22" height="22" viewBox="0 0 22 22" fill="none" aria-hidden="true">
      <circle cx="11" cy="11" r="8.5" stroke="currentColor" strokeWidth="1.6" fill={active ? 'rgb(var(--brand) / 0.15)' : 'none'}/>
      <path d="M11 6.5V11l3 2" stroke={active ? 'rgb(var(--brand))' : 'currentColor'} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"/>
    </svg>
  )
}

function ProblemsIcon({ active }: { active: boolean }) {
  return (
    <svg width="22" height="22" viewBox="0 0 22 22" fill="none" aria-hidden="true">
      <path d="M11 2.5L20 18.5H2L11 2.5z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" fill={active ? 'rgb(var(--brand) / 0.15)' : 'none'}/>
      <path d="M11 8.5v4.5" stroke={active ? 'rgb(var(--brand))' : 'currentColor'} strokeWidth="1.6" strokeLinecap="round"/>
      <circle cx="11" cy="15.6" r="1" fill={active ? 'rgb(var(--brand))' : 'currentColor'}/>
    </svg>
  )
}

function MoreIcon({ active }: { active: boolean }) {
  const color = active ? 'rgb(var(--brand))' : 'currentColor'
  return (
    <svg width="22" height="22" viewBox="0 0 22 22" fill="none" aria-hidden="true">
      <circle cx="5" cy="11" r="1.8" fill={color}/>
      <circle cx="11" cy="11" r="1.8" fill={color}/>
      <circle cx="17" cy="11" r="1.8" fill={color}/>
    </svg>
  )
}

export default function MobileBottomNav() {
  const { locale } = useParams<{ locale: string }>()
  const pathname = usePathname()
  const router = useRouter()
  const t = useTranslations('staff.nav')
  const tPC = useTranslations('pageContainer')
  const { company } = useTheme()
  const pendingRequests = usePendingRequestCount()
  const [moreOpen, setMoreOpen] = useState(false)
  const canManage = useCanManage()
  const manager = canManage === true
  const pendingTimeOff = usePendingTimeOffCount(manager) // staff blocks waiting for approval (177)
  // Menus per type (Cowork staff plan, Kevin 2027-01-01): cleaners and mechanics get Today · My jobs ·
  // (Problems for mechanics) · Vehicles · More; no Bookings. Managers keep the full bar.
  const kind = useStaffKind()
  const worker = kind !== null && !kind.manager
  // Set-up pages (251): admins, and managers with the "Can edit set-up and prices" tick.
  const setup = manager && kind?.setup === true

  // Hide on auth/non-authenticated pages
  if (AUTH_PATH_FRAGMENTS.some(f => pathname.includes(f))) return null

  const coreAccess = company?.core_operations_access ?? true
  const reviewFunnelAccess = company?.review_funnel_access ?? true

  const tabs: { key: string; href: string; Icon: (p: { active: boolean }) => React.ReactElement; label?: string }[] = [
    ...(coreAccess && worker ? [
      { key: 'operations',   href: `/${locale}/staff/operations`,   Icon: OperationsIcon, label: 'today' },
      { key: 'availability', href: `/${locale}/staff/availability`, Icon: JobsIcon },
      ...(kind?.mechanic ? [{ key: 'problems', href: `/${locale}/staff/problems`, Icon: ProblemsIcon }] : []),
      { key: 'vehicles',     href: `/${locale}/staff/vehicles`,     Icon: VehiclesIcon },
    ] : coreAccess ? [
      { key: 'operations', href: `/${locale}/staff/operations`, Icon: OperationsIcon },
      { key: 'bookings',   href: `/${locale}/staff/bookings`,   Icon: BookingsIcon   },
      { key: 'vehicles',   href: `/${locale}/staff/vehicles`,   Icon: VehiclesIcon   },
      { key: 'checklists', href: `/${locale}/staff/checklists`, Icon: ChecklistsIcon },
    ] : []),
  ]
  const onTab = tabs.some(({ href }) => pathname === href || pathname.startsWith(href + '/'))
  const isMoreActive = !onTab && MORE_SECTION_PREFIXES.some(p => pathname.includes(p))

  // Quick tidy (usability audit 2026-12-31): daily pages first, set-up pages under their own heading.
  const moreLinksAll: { key: string; href: string }[] = [
    ...(coreAccess ? [
      // Requests and Clients hold guest contact details and prices: managers only (Kevin 2027-01-01).
      ...(manager ? [{ key: 'requests', href: `/${locale}/staff/requests` }] : []),
      ...(worker ? [
        { key: 'timeOff',    href: `/${locale}/staff/time-off`   },
        { key: 'pay',        href: `/${locale}/staff/pay`        },
        ...(kind?.mechanic ? [] : [{ key: 'problems', href: `/${locale}/staff/problems` }]),
        { key: 'checklists', href: `/${locale}/staff/checklists` },
      ] : [
        { key: 'availability', href: `/${locale}/staff/availability` },
        { key: 'problems',     href: `/${locale}/staff/problems`     },
      ]),
      ...(manager ? [{ key: 'team', href: `/${locale}/staff/team` }] : []),
      ...(manager ? [{ key: 'customers', href: `/${locale}/staff/customers` }] : []),
      // Set-up and company pages are for managers only.
      ...(manager ? [
        { key: 'reports',    href: `/${locale}/staff/reports`         },
        { key: 'vouchers',   href: `/${locale}/staff/vouchers`        },
      ] : []),
      ...(setup ? [
        { key: 'setupGuide', href: `/${locale}/staff/setup`           },
        { key: 'pricing',   href: `/${locale}/staff/pricing`          },
        { key: 'guestContent', href: `/${locale}/staff/guest-content` },
        { key: 'guestMessages', href: `/${locale}/staff/settings/messages` },
        { key: 'terms',     href: `/${locale}/staff/settings/terms`    },
        { key: 'billing',   href: `/${locale}/staff/settings/billing` },
      ] : []),
    ] : []),
    ...(reviewFunnelAccess && setup ? [
      { key: 'addons', href: `/${locale}/staff/addons` },
    ] : []),
    ...(coreAccess && setup ? [
      { key: 'company',   href: `/${locale}/staff/company`          },
    ] : []),
    { key: 'notifications', href: `/${locale}/staff/settings/notifications` },
  ]
  const DAILY = new Set(['requests', 'availability', 'problems', 'timeOff', 'pay', 'checklists', 'customers', 'reports', 'vouchers'])
  const moreLinks = [...moreLinksAll.filter(l => DAILY.has(l.key)), ...moreLinksAll.filter(l => !DAILY.has(l.key))]
  const firstSetup = moreLinks.find(l => !DAILY.has(l.key))?.key
  const hasDaily = moreLinks.some(l => DAILY.has(l.key))
  const groupHeading = (text: string, testId: string) => (
    <div data-testid={testId} style={{ padding: 'var(--space-2) var(--space-4) var(--space-1)', fontSize: '12px', fontWeight: 600, color: 'rgb(var(--muted))' }}>{text}</div>
  )

  const handleSignOut = async () => {
    setMoreOpen(false)
    const supabase = createClient()
    await clearOfflinePages() // saved staff pages stay with the user who signed out
    await supabase.auth.signOut({ scope: 'local' }) // this device only
    router.push(`/${locale}`)
  }

  return (
    <>
      <style>{`
        .mobile-bottom-nav {
          display: flex;
        }
        .mobile-bottom-nav-sheet {
          display: block;
        }
        .mobile-bottom-nav-backdrop {
          display: block;
        }
        @media (min-width: 768px) {
          .mobile-bottom-nav,
          .mobile-bottom-nav-sheet,
          .mobile-bottom-nav-backdrop {
            display: none !important;
          }
        }
        @keyframes mobileSheetSlideUp {
          from { transform: translateY(100%); opacity: 0; }
          to   { transform: translateY(0);    opacity: 1; }
        }
        .mobile-sheet-animate {
          animation: mobileSheetSlideUp 0.22s cubic-bezier(0.32, 0.72, 0, 1) both;
        }
        .more-sheet-link {
          transition: color 0.15s, background 0.15s;
        }
        .more-sheet-link:not([data-active="true"]):hover {
          color: rgb(var(--text)) !important;
          background: rgb(var(--brand) / 0.06) !important;
        }
        .more-sheet-link[data-active="true"]:hover {
          background: rgb(var(--brand) / 0.18) !important;
        }
        .more-sign-out-btn {
          transition: background 0.15s;
        }
        .more-sign-out-btn:hover {
          background: rgb(var(--error) / 0.07) !important;
        }
        .mobile-nav-tab {
          transition: color 0.15s, background 0.15s;
        }
        .mobile-nav-tab:not([data-active="true"]):hover {
          background: rgb(var(--brand) / 0.06);
        }
        .mobile-more-btn {
          transition: color 0.15s, background 0.15s;
        }
        .mobile-more-btn:not([data-expanded="true"]):hover {
          background: rgb(var(--brand) / 0.06);
        }
      `}</style>

      {/* Backdrop */}
      {moreOpen && (
        <div
          className="mobile-bottom-nav-backdrop"
          onClick={() => setMoreOpen(false)}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0, 0, 0, 0.35)',
            zIndex: 49,
          }}
        />
      )}

      {/* More sheet */}
      {moreOpen && (
        <div
          className="mobile-bottom-nav-sheet mobile-sheet-animate"
          style={{
            position: 'fixed',
            bottom: 'calc(60px + env(safe-area-inset-bottom))',
            left: 0,
            right: 0,
            background: 'rgb(var(--surface))',
            borderTop: '1px solid rgb(var(--border))',
            borderRadius: 'var(--radius-lg) var(--radius-lg) 0 0',
            zIndex: 50,
            padding: 'var(--space-3) var(--space-3) var(--space-2)',
            boxShadow: '0 -4px 24px rgba(0,0,0,0.12)',
            maxHeight: 'calc(100dvh - 120px - env(safe-area-inset-bottom))',
            overflowY: 'auto',
          }}
        >
          {moreLinks.map(({ key, href }, i) => {
            const isActive = pathname === href || pathname.startsWith(href + '/')
            return (
              <Fragment key={key}>
              {i === 0 && hasDaily && firstSetup !== key && groupHeading(t('groupDaily'), 'more-group-daily')}
              {key === firstSetup && hasDaily && groupHeading(t('groupSetup'), 'more-group-setup')}
              <Link
                href={href}
                onClick={() => setMoreOpen(false)}
                data-testid={`more-link-${key}`}
                data-active={isActive ? 'true' : undefined}
                className="more-sheet-link"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  padding: 'var(--space-3) var(--space-4)',
                  borderRadius: 'var(--radius)',
                  fontSize: '15px',
                  fontWeight: isActive ? 600 : 500,
                  color: isActive ? 'rgb(var(--brand))' : 'rgb(var(--text))',
                  background: isActive ? 'rgb(var(--brand-light))' : 'transparent',
                  textDecoration: 'none',
                  marginBottom: 'var(--space-1)',
                }}
              >
                {t(key)}
                {key === 'requests' && pendingRequests > 0 && (
                  <span data-testid="nav-requests-count" style={{ marginLeft: 8, padding: '0 7px', borderRadius: 999, fontSize: '12px', fontWeight: 700, color: '#fff', background: 'rgb(var(--brand))' }}>{pendingRequests}</span>
                )}
                {key === 'team' && pendingTimeOff > 0 && (
                  <span data-testid="nav-availability-count" style={{ marginLeft: 8, padding: '0 7px', borderRadius: 999, fontSize: '12px', fontWeight: 700, color: '#fff', background: 'rgb(var(--brand))' }}>{pendingTimeOff}</span>
                )}
              </Link>
              </Fragment>
            )
          })}
          <div style={{ height: '1px', background: 'rgb(var(--border))', margin: 'var(--space-2) var(--space-4)' }} />
          <TextSizeControl fontSize={15} />
          <div style={{ height: '1px', background: 'rgb(var(--border))', margin: 'var(--space-2) var(--space-4)' }} />
          <button
            type="button"
            onClick={handleSignOut}
            data-testid="more-signout"
            className="more-sign-out-btn"
            style={{
              display: 'flex',
              alignItems: 'center',
              width: '100%',
              padding: 'var(--space-3) var(--space-4)',
              borderRadius: 'var(--radius)',
              fontSize: '15px',
              fontWeight: 500,
              color: 'rgb(var(--error))',
              background: 'transparent',
              border: 'none',
              cursor: 'pointer',
              textAlign: 'left',
            }}
          >
            {tPC('signOut')}
          </button>
        </div>
      )}

      {/* Bottom nav bar */}
      <nav
        className="mobile-bottom-nav"
        data-manager={canManage === null ? 'loading' : String(canManage)}
        style={{
          position: 'fixed',
          bottom: 0,
          left: 0,
          right: 0,
          height: 'calc(60px + env(safe-area-inset-bottom))',
          paddingBottom: 'env(safe-area-inset-bottom)',
          background: 'rgb(var(--surface))',
          borderTop: '1px solid rgb(var(--border))',
          alignItems: 'stretch',
          zIndex: 50,
          boxShadow: '0 -1px 0 rgb(var(--border))',
        }}
        aria-label="Main navigation"
      >
        {tabs.map(({ key, href, Icon, label }) => {
          const isActive = pathname === href || pathname.startsWith(href + '/')
          return (
            <Link
              key={key}
              href={href}
              onClick={() => setMoreOpen(false)}
              data-active={isActive ? 'true' : undefined}
              data-testid={`tab-link-${key}`}
              className="mobile-nav-tab"
              style={{
                flex: 1,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '3px',
                fontSize: '11px',
                fontWeight: isActive ? 600 : 400,
                color: isActive ? 'rgb(var(--brand))' : 'rgb(var(--muted))',
                textDecoration: 'none',
                letterSpacing: '0.01em',
              }}
            >
              <Icon active={isActive} />
              {/* Settings audit fix 8: the 5-tab bar keeps the short word; menus and the page say "Vehicle condition". */}
              {t(label ?? (key === 'checklists' ? 'checklistsShort' : key))}
            </Link>
          )
        })}

        {/* More button */}
        <button
          type="button"
          onClick={() => setMoreOpen(v => !v)}
          data-testid="nav-more"
          className="mobile-more-btn"
          style={{
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '3px',
            fontSize: '11px',
            fontWeight: isMoreActive || moreOpen ? 600 : 400,
            color: isMoreActive || moreOpen ? 'rgb(var(--brand))' : 'rgb(var(--muted))',
            background: 'transparent',
            border: 'none',
            cursor: 'pointer',
            letterSpacing: '0.01em',
          }}
          aria-expanded={moreOpen}
          aria-haspopup="menu"
          data-expanded={moreOpen ? 'true' : undefined}
        >
          <MoreIcon active={isMoreActive || moreOpen} />
          {t('more')}{pendingRequests + pendingTimeOff > 0 ? ` (${pendingRequests + pendingTimeOff})` : ''}
        </button>
      </nav>
    </>
  )
}
