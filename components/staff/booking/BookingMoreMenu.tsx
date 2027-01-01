'use client'

// Usability PR 4 (Kevin 2026-12-31): the booking page's "More ⋯" menu. Everything that is not the
// one next step lives here: jumps (checklists, contract), the guest link, cancel, the evidence
// downloads, revert, and Delete, kept apart in red at the very bottom (never next to a download).
// Keeps the old test ids, so a test only opens the menu first. No data of its own.

import { useEffect, useRef, useState } from 'react'
import { hint as hintProps } from '@/lib/ui/hint'

export interface MoreItem {
  key: string
  testId: string
  label: string
  onClick?: () => void
  href?: string
  newTab?: boolean
  /** A toggle (e.g. Share): shows pressed and keeps the menu open. */
  pressed?: boolean
  danger?: boolean
  disabled?: boolean
  hint?: string
  /** 'files': the downloads and revert, under a divider. */
  group?: 'files'
}

const itemStyle: React.CSSProperties = {
  display: 'flex', alignItems: 'center', width: '100%', minHeight: 44, padding: '8px 14px', textAlign: 'left',
  background: 'none', border: 'none', borderRadius: 6, cursor: 'pointer', fontSize: 14, color: 'rgb(var(--text))', textDecoration: 'none',
}

export default function BookingMoreMenu({ label, items, error }: { label: string; items: MoreItem[]; error?: string | null }) {
  const [open, setOpen] = useState(false)
  const [last, setLast] = useState<string | null>(null)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent | TouchEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false) }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('touchstart', onDown)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('touchstart', onDown); document.removeEventListener('keydown', onKey) }
  }, [open])

  const main = items.filter((i) => !i.group && !i.danger)
  const files = items.filter((i) => i.group === 'files' && !i.danger)
  const danger = items.filter((i) => i.danger)

  const render = (i: MoreItem) => {
    const style: React.CSSProperties = { ...itemStyle, ...(i.danger ? { color: 'rgb(var(--error))', fontWeight: 600 } : {}),
      ...(i.pressed ? { background: 'rgb(var(--primary) / 0.1)' } : {}), ...(i.disabled ? { opacity: 0.5, cursor: 'not-allowed' } : {}) }
    const extra = i.hint ? hintProps(i.hint) : {}
    if (i.href) {
      return (
        <a key={i.key} role="menuitem" href={i.href} data-testid={i.testId} style={style} {...extra}
          {...(i.newTab ? { target: '_blank', rel: 'noopener noreferrer' } : {})} onClick={() => setOpen(false)}>{i.label}</a>
      )
    }
    return (
      <button key={i.key} type="button" role="menuitem" data-testid={i.testId} style={style} disabled={i.disabled} {...extra}
        {...(i.pressed !== undefined ? { 'aria-pressed': i.pressed, 'aria-expanded': i.pressed } : {})}
        onClick={() => { setLast(i.key); if (i.pressed === undefined && !i.danger) setOpen(false); i.onClick?.() }}>{i.label}</button>
    )
  }
  const divider = <hr style={{ margin: '4px 0', border: 'none', borderTop: '1px solid rgb(var(--border))' }} />

  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <button type="button" className="btn btn-secondary" data-testid="booking-actions-more" aria-haspopup="menu" aria-expanded={open}
        onClick={() => setOpen((o) => !o)} style={{ fontSize: '14px', minHeight: 44 }}>{label} ⋯</button>
      {open && (
        <div role="menu" data-testid="booking-actions-menu"
          style={{ position: 'absolute', right: 0, top: 'calc(100% + 4px)', zIndex: 30, minWidth: 240, maxWidth: 'calc(100vw - 32px)', padding: 6,
            background: 'rgb(var(--surface-raised))', border: '1px solid rgb(var(--border))', borderRadius: 'var(--radius)', boxShadow: '0 8px 24px rgb(0 0 0 / 0.15)' }}>
          {main.map(render)}
          {files.length > 0 && <>{divider}{files.map(render)}</>}
          {danger.length > 0 && <>{divider}<div style={{ height: 8 }} />{danger.map(render)}</>}
          {error && last === 'delete' && (
            <p role="alert" data-testid="booking-actions-error" style={{ margin: '6px 8px', fontSize: 13, color: 'rgb(var(--error))' }}>{error}</p>
          )}
        </div>
      )}
    </div>
  )
}
