'use client'

// The "Tips" button (was "?") in the staff menus (migration 186): "Show tips for this page" replays the page's
// tour even with the helper off; the switch turns the helper on or off for this person (all devices).

import { useEffect, useRef, useState } from 'react'
import { usePathname } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { tourFor } from '@/lib/helper/tours'
import { helperActions, loadHelper, useHelper } from '@/lib/helper/store'

export default function HelperButton() {
  const t = useTranslations('helper')
  const pathname = usePathname()
  const h = useHelper()
  const tour = tourFor(pathname)
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => { void loadHelper() }, [])
  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false) }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', esc)
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc) }
  }, [open])

  return (
    <div ref={ref} style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
      <button type="button" data-testid="helper-button" aria-haspopup="menu" aria-expanded={open} aria-label={`${t('button')}: ${t('menuLabel')}`} title={t('menuLabel')}
        onClick={() => setOpen((o) => !o)}
        style={{ height: 32, padding: '0 10px', borderRadius: 999, border: '1px solid rgb(var(--border))', background: open ? 'rgb(var(--brand) / 0.08)' : 'transparent', color: 'rgb(var(--text-secondary))', fontWeight: 600, fontSize: 13, cursor: 'pointer', lineHeight: 1, display: 'inline-flex', alignItems: 'center', gap: 4, whiteSpace: 'nowrap', flexShrink: 0 }}>
        {/* Kevin 2026-12-24: says "Tips" instead of a bare "?". 2026-12-31: quiet grey, not red (usability audit). */}
        <span aria-hidden="true">💡</span>{t('button')}
      </button>
      {open && (
        <div role="menu" data-testid="helper-menu"
          style={{ position: 'absolute', top: 'calc(100% + 6px)', right: 0, zIndex: 1000, minWidth: 230, background: 'rgb(var(--surface))', border: '1px solid rgb(var(--border))', borderRadius: 'var(--radius)', boxShadow: '0 8px 24px rgb(0 0 0 / 0.12)', padding: 'var(--space-2)', display: 'flex', flexDirection: 'column', gap: 6, fontSize: 14 }}>
          <button type="button" role="menuitem" className="btn btn-secondary" data-testid="helper-replay" disabled={!tour}
            onClick={() => { if (tour) helperActions.start(tour.id, true); setOpen(false) }} style={{ fontSize: 13, justifyContent: 'flex-start' }}>
            {tour ? t('replay') : t('noTour')}
          </button>
          <label style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '4px 6px', cursor: 'pointer' }}>
            <input type="checkbox" data-testid="helper-toggle" checked={h.enabled} disabled={!h.loaded}
              onChange={(e) => void helperActions.setEnabled(e.target.checked)} />
            {t('switch')}
          </label>
          <span style={{ fontSize: 12, color: 'rgb(var(--muted))', padding: '0 6px' }}>{t('switchHelp')}</span>
          <label style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '4px 6px', cursor: 'pointer', borderTop: '1px solid rgb(var(--border) / 0.6)', marginTop: 2, paddingTop: 8 }}>
            <input type="checkbox" data-testid="hints-toggle" checked={h.hints} disabled={!h.loaded}
              onChange={(e) => void helperActions.setHints(e.target.checked)} />
            {t('hintsSwitch')}
          </label>
          <span style={{ fontSize: 12, color: 'rgb(var(--muted))', padding: '0 6px' }}>{t('hintsSwitchHelp')}</span>
        </div>
      )}
    </div>
  )
}
