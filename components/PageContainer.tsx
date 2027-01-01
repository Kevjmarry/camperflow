'use client'

import ScrollToHash from '@/components/ScrollToHash'
import React from "react";
import { useRouter, useParams, usePathname } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { clearOfflinePages } from '@/lib/offline/pagesCache'

interface PageContainerProps {
  children: React.ReactNode
  title?: string
  maxWidth?: string
  showSignOut?: boolean
  rightActions?: React.ReactNode
  topBanner?: React.ReactNode
}

export default function PageContainer({
  children,
  title,
  maxWidth = '1400px',
  showSignOut = true,
  rightActions,
  topBanner,
}: PageContainerProps) {
  const router = useRouter()
  const params = useParams()
  const t = useTranslations('pageContainer')
  // Quick tidy (usability audit 2026-12-31): staff pages carry no Sign out row; it lives in the phone's
  // More menu and the desktop company menu. Guest and webmaster pages keep it.
  const isStaff = (usePathname() ?? '').includes('/staff/')
  const signOutRow = showSignOut && !isStaff

  const handleSignOut = async () => {
    const supabase = createClient()
    await clearOfflinePages() // saved staff pages stay with the user who signed out
    await supabase.auth.signOut({ scope: 'local' }) // this device only
    const locale = params.locale as string
    router.push(`/${locale}`)
  }

  return (
    <div
      style={{
        minHeight: 'calc(100dvh / var(--cf-zoom, 1))',
        background: 'rgb(var(--app-bg))',
        color: 'rgb(var(--text))',
      }}
    >
      <div
        className="page-container-inner"
        style={{
          width: '100%',
          maxWidth,
          margin: '0 auto',
          '--page-container-pb': showSignOut
            ? 'calc(96px + env(safe-area-inset-bottom))'
            : 'calc(60px + env(safe-area-inset-bottom))',
        } as React.CSSProperties}
      >
        <ScrollToHash />
        {topBanner}
        {(title || signOutRow || rightActions) && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              marginBottom: 'var(--space-6)',
              flexWrap: 'wrap',
              gap: 'var(--space-3)',
            }}
          >
            {title ? (
              <h1
                style={{
                  fontSize: '1.5rem',
                  fontWeight: '600',
                  color: 'rgb(var(--text))',
                  margin: 0,
                }}
              >
                {title}
              </h1>
            ) : (
              <div />
            )}

            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
              {rightActions}
              {signOutRow && (
                <button onClick={handleSignOut} className="btn btn-secondary page-signout">
                  {t('signOut')}
                </button>
              )}
            </div>
          </div>
        )}

        {children}
      </div>
    </div>
  )
}