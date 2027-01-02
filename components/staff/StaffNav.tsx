'use client'

import Link from 'next/link'
import { useParams, usePathname, useRouter } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { useRef, useEffect, useState } from 'react'
import LocaleSwitcher from '@/components/LocaleSwitcher'
import { useTheme } from '@/contexts/ThemeContext'
import { usePendingRequestCount } from './usePendingRequestCount'
import { useCanManage, useStaffKind } from './useCanManage'
import { usePendingTimeOffCount } from './usePendingTimeOffCount'
import { createClient } from '@/lib/supabase/client'
import { clearOfflinePages } from '@/lib/offline/pagesCache'
import HelperButton from '@/components/staff/helper/HelperButton'
import TextSizeControl from '@/components/staff/TextSizeControl'
import SettingsSearch from '@/components/staff/SettingsSearch'

type NavLink = { key: string; href: string; label?: string }
type MenuKey = 'setup' | 'account'

export default function StaffNav() {
  const { locale } = useParams<{ locale: string }>()
  const pathname = usePathname()
  const t = useTranslations('staff.nav')
  const tPC = useTranslations('pageContainer')
  const router = useRouter()
  const [openMenu, setOpenMenu] = useState<MenuKey | null>(null)
  const menusRef = useRef<HTMLDivElement>(null)
  const { company } = useTheme()
  const pendingRequests = usePendingRequestCount()
  const canManage = useCanManage()
  const manager = canManage === true
  const pendingTimeOff = usePendingTimeOffCount(manager) // staff blocks waiting for approval (177)
  // Menus per type (Cowork staff plan, Kevin 2027-01-01): cleaners and mechanics see Today, My jobs,
  // Problems, Vehicles, Time off and My pay; no Bookings.
  const kind = useStaffKind()
  const worker = kind !== null && !kind.manager
  // Set-up pages (251): admins, and managers with the "Can edit set-up and prices" tick.
  const setup = manager && kind?.setup === true
  const scrollRef = useRef<HTMLDivElement>(null)
  const [showLeft, setShowLeft] = useState(false)
  const [showRight, setShowRight] = useState(false)

  const coreAccess = company?.core_operations_access ?? true
  const reviewFunnelAccess = company?.review_funnel_access ?? true

  // Everyday pages sit in the bar; set-up pages and company/account pages sit in two menus.
  const links: NavLink[] = coreAccess && worker ? [
    { key: 'operations',   href: `/${locale}/staff/operations`, label: 'today' },
    { key: 'availability', href: `/${locale}/staff/availability` },
    { key: 'problems',     href: `/${locale}/staff/problems` },
    { key: 'vehicles',     href: `/${locale}/staff/vehicles` },
    { key: 'timeOff',      href: `/${locale}/staff/time-off` },
    { key: 'pay',          href: `/${locale}/staff/pay` },
  ] : coreAccess ? [
    { key: 'operations',  href: `/${locale}/staff/operations` },
    { key: 'bookings',    href: `/${locale}/staff/bookings` },
    // Requests and Clients hold guest contact details and prices: managers only (Kevin 2027-01-01).
    ...(manager ? [{ key: 'requests', href: `/${locale}/staff/requests` }] : []),
    { key: 'vehicles',    href: `/${locale}/staff/vehicles` },
    ...(manager ? [{ key: 'customers', href: `/${locale}/staff/customers` }] : []),
    { key: 'availability', href: `/${locale}/staff/availability` }, // jobs (239) and problems (245)
    { key: 'problems',     href: `/${locale}/staff/problems` },
    // Earnings report (157): managers only.
    ...(manager ? [{ key: 'reports', href: `/${locale}/staff/reports` }] : []),
    // Usability PR 5: gift vouchers have their own page next to Reports (out of Pricing).
    ...(manager ? [{ key: 'vouchers', href: `/${locale}/staff/vouchers` }] : []),
  ] : []
  // Set-up and company pages are for managers; other staff keep Checklists and Notifications.
  const setupLinks: NavLink[] = coreAccess ? [
    { key: 'checklists',   href: `/${locale}/staff/checklists` },
    ...(setup ? [
      { key: 'setupGuide',   href: `/${locale}/staff/setup` },
      { key: 'guestContent', href: `/${locale}/staff/guest-content` },
      { key: 'guestMessages', href: `/${locale}/staff/settings/messages` },
      { key: 'pricing',      href: `/${locale}/staff/pricing` },
      { key: 'terms',        href: `/${locale}/staff/settings/terms` },
    ] : []),
  ] : []
  const accountLinks: NavLink[] = [
    ...(coreAccess && setup ? [{ key: 'company', href: `/${locale}/staff/company` }] : []),
    ...(coreAccess && manager ? [{ key: 'team', href: `/${locale}/staff/team` }] : []),
    { key: 'notifications', href: `/${locale}/staff/settings/notifications` },
    ...(reviewFunnelAccess && setup ? [{ key: 'addons', href: `/${locale}/staff/addons` }] : []),
    ...(coreAccess && setup ? [{ key: 'billing', href: `/${locale}/staff/settings/billing` }] : []),
  ]

  const isActive = (href: string) => pathname === href || pathname.startsWith(href + '/')

  // Close menus on outside click and Escape (menu links close them on click).
  useEffect(() => {
    if (!openMenu) return
    const onDown = (e: MouseEvent) => {
      if (menusRef.current && !menusRef.current.contains(e.target as Node)) setOpenMenu(null)
    }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpenMenu(null) }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [openMenu])

  const handleSignOut = async () => {
    setOpenMenu(null)
    await clearOfflinePages() // saved staff pages stay with the user who signed out
    await createClient().auth.signOut({ scope: 'local' }) // this device only
    router.push(`/${locale}`)
  }

  function updateFades() {
    const el = scrollRef.current
    if (!el) return
    setShowLeft(el.scrollLeft > 4)
    setShowRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 4)
  }

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    updateFades()
    el.addEventListener('scroll', updateFades, { passive: true })
    const ro = new ResizeObserver(updateFades)
    ro.observe(el)
    return () => {
      el.removeEventListener('scroll', updateFades)
      ro.disconnect()
    }
  }, [])

  // Scroll active tab into view on mount / route change
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const active = el.querySelector<HTMLElement>('[data-active="true"]')
    if (active) {
      active.scrollIntoView({ inline: 'nearest', block: 'nearest' })
    }
    updateFades()
  }, [pathname])

  if (pathname.endsWith('/staff/login')) return null

  return (
    <nav
      className="staff-top-nav"
      data-manager={canManage === null ? 'loading' : String(canManage)}
      style={{
        width: '100%',
        background: 'rgb(var(--surface))',
        borderBottom: '1px solid rgb(var(--border))',
        display: 'flex',
        alignItems: 'stretch',
      }}
    >
      <style>{`
        .staff-nav-inner::-webkit-scrollbar { display: none; }
        .staff-nav-inner { -ms-overflow-style: none; scrollbar-width: none; }
        .staff-nav-fade {
          position: absolute;
          top: 0;
          bottom: 0;
          width: 40px;
          pointer-events: none;
          z-index: 1;
          transition: opacity 0.15s;
        }
        .staff-nav-fade-left {
          left: 0;
          background: linear-gradient(to right, rgb(var(--surface)), transparent);
        }
        .staff-nav-fade-right {
          right: 0;
          background: linear-gradient(to left, rgb(var(--surface)), transparent);
        }
        .staff-nav-arrow {
          position: absolute;
          top: 50%;
          transform: translateY(-50%);
          z-index: 2;
          display: flex;
          align-items: center;
          justify-content: center;
          width: 24px;
          height: 24px;
          color: rgb(var(--muted));
          pointer-events: none;
          transition: opacity 0.15s;
        }
        .staff-nav-arrow-left { left: 2px; }
        .staff-nav-arrow-right { right: 2px; }
        @media (max-width: 767px) {
          .staff-top-nav { display: none !important; }
        }
        @media (min-width: 768px) {
          .staff-nav-fade, .staff-nav-arrow { display: none !important; }
        }
        .staff-nav-link {
          transition: color 0.15s, background 0.15s;
          border-radius: var(--radius-sm) var(--radius-sm) 0 0;
        }
        .staff-nav-link:not([data-active="true"]):hover {
          color: rgb(var(--text-secondary)) !important;
          background: rgb(var(--brand) / 0.06);
        }
        .staff-nav-link[data-active="true"]:hover {
          background: rgb(var(--brand) / 0.07);
        }
        .staff-nav-menu {
          position: absolute;
          top: calc(100% + 1px);
          min-width: 220px;
          z-index: 50;
          padding: var(--space-1) 0;
          background: rgb(var(--surface));
          border: 1px solid rgb(var(--border));
          border-radius: var(--radius-sm);
          box-shadow: 0 8px 24px rgb(0 0 0 / 0.12);
        }
        .staff-nav-menu-item {
          display: block;
          width: 100%;
          text-align: left;
          padding: 10px var(--space-4);
          font-size: 14px;
          color: rgb(var(--text));
          text-decoration: none;
          background: none;
          border: none;
          cursor: pointer;
          white-space: nowrap;
        }
        .staff-nav-menu-item:hover { background: rgb(var(--brand) / 0.06); }
        .staff-nav-menu-item[data-active="true"] { color: rgb(var(--brand)); font-weight: 600; }
        /* The page's own Sign out button: on desktop it lives in the company menu instead. */
        @media (min-width: 768px) {
          .page-signout { display: none !important; }
        }
      `}</style>

      {/* Scrollable links + fade indicators */}
      <div style={{ flex: 1, position: 'relative', overflow: 'hidden', minWidth: 0 }}>
        {/* Left fade + chevron */}
        <div
          className="staff-nav-fade staff-nav-fade-left"
          style={{ opacity: showLeft ? 1 : 0 }}
        />
        <div
          className="staff-nav-arrow staff-nav-arrow-left"
          style={{ opacity: showLeft ? 1 : 0 }}
          aria-hidden="true"
        >
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
            <path d="M8 2L4 6l4 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
          </svg>
        </div>

        {/* Right fade + chevron */}
        <div
          className="staff-nav-fade staff-nav-fade-right"
          style={{ opacity: showRight ? 1 : 0 }}
        />
        <div
          className="staff-nav-arrow staff-nav-arrow-right"
          style={{ opacity: showRight ? 1 : 0 }}
          aria-hidden="true"
        >
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
            <path d="M4 2l4 4-4 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
          </svg>
        </div>

        <div
          ref={scrollRef}
          className="staff-nav-inner"
          style={{
            height: '100%',
            padding: '0 var(--space-4)',
            display: 'flex',
            alignItems: 'stretch',
            overflowX: 'auto',
          }}
        >
          {links.map(({ key, href, label }) => {
            const active = isActive(href)
            return (
              <Link
                key={key}
                href={href}
                data-active={active ? 'true' : undefined}
                data-testid={`nav-link-${key}`}
                className="staff-nav-link"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  padding: 'var(--space-3) var(--space-4)',
                  minHeight: '44px',
                  fontSize: '14px',
                  fontWeight: active ? 600 : 400,
                  color: active ? 'rgb(var(--brand))' : 'rgb(var(--muted))',
                  textDecoration: 'none',
                  borderBottom: active
                    ? '2px solid rgb(var(--brand))'
                    : '2px solid transparent',
                  whiteSpace: 'nowrap',
                  flexShrink: 0,
                }}
              >
                {t(label ?? key)}
                {key === 'requests' && pendingRequests > 0 && (
                  <span data-testid="nav-requests-count" style={{ marginLeft: 6, padding: '0 6px', borderRadius: 999, fontSize: '12px', fontWeight: 700, color: '#fff', background: 'rgb(var(--brand))' }}>{pendingRequests}</span>
                )}
              </Link>
            )
          })}
        </div>
      </div>

      <div ref={menusRef} style={{ display: 'flex', alignItems: 'stretch', flexShrink: 0 }}>
        {/* Setup menu */}
        {setupLinks.length > 0 && (() => {
          const active = setupLinks.some((l) => isActive(l.href))
          return (
            <div style={{ position: 'relative', display: 'flex' }}>
              <button
                type="button"
                data-testid="nav-setup"
                aria-haspopup="menu"
                aria-expanded={openMenu === 'setup'}
                data-active={active ? 'true' : undefined}
                className="staff-nav-link"
                onClick={() => setOpenMenu(openMenu === 'setup' ? null : 'setup')}
                style={{
                  display: 'flex', alignItems: 'center', gap: 4,
                  padding: 'var(--space-3) var(--space-4)', minHeight: '44px', fontSize: '14px',
                  fontWeight: active ? 600 : 400,
                  color: active ? 'rgb(var(--brand))' : 'rgb(var(--muted))',
                  background: 'none', border: 'none', cursor: 'pointer',
                  borderBottom: active ? '2px solid rgb(var(--brand))' : '2px solid transparent',
                  whiteSpace: 'nowrap',
                }}
              >
                {t('setup')}
                <svg width="10" height="10" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                  <path d="M2 4l4 4 4-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
                </svg>
              </button>
              {openMenu === 'setup' && (
                <div className="staff-nav-menu" role="menu" data-testid="nav-setup-menu" style={{ left: 0 }}>
                  {setupLinks.map(({ key, href }) => (
                    <Link key={key} href={href} role="menuitem" className="staff-nav-menu-item"
                      data-testid={`nav-link-${key}`} data-active={isActive(href) ? 'true' : undefined}
                      onClick={() => setOpenMenu(null)}>
                      {t(key)}
                    </Link>
                  ))}
                </div>
              )}
            </div>
          )
        })()}

        {/* Settings search (2026-12-23) */}
        <div style={{ display: 'flex', alignItems: 'center', borderLeft: '1px solid rgb(var(--border))' }}>
          <SettingsSearch variant="desktop" />
        </div>

        {/* Page helper (186): ? → tips for this page, helper on/off */}
        <div style={{ display: 'flex', alignItems: 'center', padding: '0 var(--space-2)', borderLeft: '1px solid rgb(var(--border))' }}>
          <HelperButton />
        </div>

        {/* Company / account menu — pinned right */}
        {(() => {
          const active = accountLinks.some((l) => isActive(l.href))
          return (
            <div style={{ position: 'relative', display: 'flex', borderLeft: '1px solid rgb(var(--border))' }}>
              <button
                type="button"
                data-testid="nav-account"
                aria-haspopup="menu"
                aria-expanded={openMenu === 'account'}
                onClick={() => setOpenMenu(openMenu === 'account' ? null : 'account')}
                style={{
                  display: 'flex', alignItems: 'center', gap: 'var(--space-2)',
                  padding: '0 var(--space-3)', background: active ? 'rgb(var(--brand) / 0.06)' : 'none',
                  border: 'none', cursor: 'pointer',
                }}
              >
                <span style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '1px' }}>
                  <span style={{ fontSize: '12px', fontWeight: 600, color: active ? 'rgb(var(--brand))' : 'rgb(var(--foreground))', lineHeight: 1.2, whiteSpace: 'nowrap' }}>
                    {company?.name ?? t('account')}
                  </span>
                  {company && (
                    <span style={{ fontSize: '12px', color: 'rgb(var(--muted))', lineHeight: 1.2, fontFamily: 'monospace', letterSpacing: '0.04em' }}>
                      {company.id.slice(0, 6)}
                    </span>
                  )}
                </span>
                <svg width="10" height="10" viewBox="0 0 12 12" fill="none" aria-hidden="true" style={{ color: 'rgb(var(--muted))' }}>
                  <path d="M2 4l4 4 4-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
                </svg>
              </button>
              {openMenu === 'account' && (
                <div className="staff-nav-menu" role="menu" data-testid="nav-account-menu" style={{ right: 0 }}>
                  {accountLinks.map(({ key, href }) => (
                    <Link key={key} href={href} role="menuitem" className="staff-nav-menu-item"
                      data-testid={`nav-link-${key}`} data-active={isActive(href) ? 'true' : undefined}
                      onClick={() => setOpenMenu(null)}>
                      {t(key)}
                      {/* Time off to approve is on the Team page (Cowork staff plan, 2027-01-01). */}
                      {key === 'team' && pendingTimeOff > 0 && (
                        <span data-testid="nav-availability-count" style={{ marginLeft: 6, padding: '0 6px', borderRadius: 999, fontSize: '12px', fontWeight: 700, color: '#fff', background: 'rgb(var(--brand))' }}>{pendingTimeOff}</span>
                      )}
                    </Link>
                  ))}
                  <div style={{ borderTop: '1px solid rgb(var(--border))', margin: 'var(--space-1) 0' }} />
                  <TextSizeControl />
                  <div style={{ borderTop: '1px solid rgb(var(--border))', margin: 'var(--space-1) 0' }} />
                  <button type="button" role="menuitem" className="staff-nav-menu-item" data-testid="nav-signout" onClick={handleSignOut}>
                    {tPC('signOut')}
                  </button>
                </div>
              )}
            </div>
          )
        })()}
      </div>

      {/* Locale switcher — pinned right, desktop only */}
      <div
        style={{
          flexShrink: 0,
          display: 'flex',
          alignItems: 'center',
          padding: '0 var(--space-3)',
          borderLeft: '1px solid rgb(var(--border))',
        }}
      >
        <LocaleSwitcher />
      </div>
    </nav>
  )
}
