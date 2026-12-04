'use client'

import { useEffect } from 'react'
import { useTheme } from '@/contexts/ThemeContext'

// Phase 0 (migration 104): after an admin logs in, moves the company's old ID document
// photos to private storage in the background (once per company; the server checks the role
// and remembers when it is done). Renders nothing.

const SESSION_KEY = 'camperflow:id-photos-secured'

export default function SecureIdPhotos() {
  const { company } = useTheme()
  const companyId = company?.id

  useEffect(() => {
    if (!companyId || typeof window === 'undefined') return
    const key = `${SESSION_KEY}:${companyId}`
    if (sessionStorage.getItem(key)) return
    sessionStorage.setItem(key, '1')

    let cancelled = false
    ;(async () => {
      for (let i = 0; i < 20 && !cancelled; i++) {
        const res = await fetch('/api/staff/storage/secure-id-photos', { method: 'POST' }).catch(() => null)
        if (!res || !res.ok) return // not an admin, or try again next session
        const body = (await res.json().catch(() => ({}))) as { done?: boolean }
        if (body.done) return
      }
    })()
    return () => { cancelled = true }
  }, [companyId])

  return null
}
