'use client'

import { useEffect, useState, type ReactNode } from 'react'
import { useTranslations } from 'next-intl'
import { hint } from '@/lib/ui/hint'

// Kevin #1: staff can put the Operations tiles in the order they like ("Arrange tiles": ↑/↓ on
// phones, drag on desktop). Getting started is not a tile: it stays on top. The order is kept per
// company in this browser (localStorage); without a saved order the default layout applies.
// The tiles keep their DOM order; only CSS `order` changes, so nothing re-mounts.

export interface OpsTile { id: string; label: string }

const key = (companyId: string) => `camperflow:ops-order:${companyId}`

export default function OpsTileOrder({ companyId, tiles, children }: { companyId: string; tiles: OpsTile[]; children: ReactNode }) {
  const t = useTranslations('staff.operations.arrange')
  const th = useTranslations('hints')
  const [order, setOrder] = useState<string[] | null>(null)
  const [open, setOpen] = useState(false)
  const [dragId, setDragId] = useState<string | null>(null)

  useEffect(() => {
    try {
      const raw = localStorage.getItem(key(companyId))
      const saved = raw ? (JSON.parse(raw) as unknown) : null
      if (Array.isArray(saved) && saved.every((x) => typeof x === 'string')) {
        // Tiles added later go to the end.
        const known = saved.filter((id) => tiles.some((x) => x.id === id))
        Promise.resolve().then(() => setOrder([...known, ...tiles.map((x) => x.id).filter((id) => !known.includes(id))]))
      }
    } catch { /* ignore */ }
  }, [companyId, tiles])

  const current = order ?? tiles.map((x) => x.id)
  const save = (next: string[] | null) => {
    setOrder(next)
    try {
      if (next) localStorage.setItem(key(companyId), JSON.stringify(next))
      else localStorage.removeItem(key(companyId))
    } catch { /* ignore */ }
  }
  const move = (id: string, by: number) => {
    const i = current.indexOf(id)
    const j = i + by
    if (i < 0 || j < 0 || j >= current.length) return
    const next = [...current]
    next.splice(i, 1)
    next.splice(j, 0, id)
    save(next)
  }
  const dropOn = (target: string) => {
    if (!dragId || dragId === target) return
    const next = current.filter((x) => x !== dragId)
    next.splice(next.indexOf(target), 0, dragId)
    save(next)
    setDragId(null)
  }

  const label = (id: string) => tiles.find((x) => x.id === id)?.label ?? id
  const small: React.CSSProperties = { fontSize: '12px', padding: '2px 8px', minHeight: 28 }

  return (
    <>
      {order && (
        <style>{current.map((id, i) => `.ops-tiles.ops-tiles-custom > #${id} { order: ${i} !important; }`).join('\n')}</style>
      )}
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: open ? 'var(--space-3)' : 0 }}>
        <button type="button" className={open ? 'btn btn-primary' : 'btn btn-secondary'} data-testid="ops-arrange" {...hint(th('arrange'))}
          aria-expanded={open} onClick={() => setOpen((o) => !o)} style={small}>
          {open ? t('done') : t('open')}
        </button>
      </div>
      {open && (
        <div data-testid="ops-arrange-panel" className="surface" style={{ padding: 'var(--space-3)', marginBottom: 'var(--space-4)', display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
          <p style={{ margin: 0, fontSize: '13px', color: 'rgb(var(--muted))' }}>{t('hint')}</p>
          <ol style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '6px' }}>
            {current.map((id, i) => (
              <li key={id} data-testid={`ops-arrange-row-${id}`} draggable
                onDragStart={() => setDragId(id)} onDragOver={(e) => e.preventDefault()} onDrop={() => dropOn(id)}
                style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', padding: '6px var(--space-3)', border: '1px solid rgb(var(--border))', borderRadius: 'var(--radius)', background: dragId === id ? 'rgb(var(--primary) / 0.08)' : 'rgb(var(--surface))', cursor: 'grab' }}>
                <span aria-hidden style={{ color: 'rgb(var(--muted))' }}>⋮⋮</span>
                <span style={{ flex: 1, fontSize: '14px' }}>{label(id)}</span>
                <button type="button" className="btn btn-secondary tap-area" data-testid={`ops-arrange-up-${id}`} disabled={i === 0}
                  aria-label={t('up', { name: label(id) })} onClick={() => move(id, -1)} style={small}>↑</button>
                <button type="button" className="btn btn-secondary tap-area" data-testid={`ops-arrange-down-${id}`} disabled={i === current.length - 1}
                  aria-label={t('down', { name: label(id) })} onClick={() => move(id, 1)} style={small}>↓</button>
              </li>
            ))}
          </ol>
          <div>
            <button type="button" className="btn btn-secondary tap-area" data-testid="ops-arrange-reset" {...hint(th('opArrangeReset'))} disabled={!order} onClick={() => save(null)} style={small}>
              {t('reset')}
            </button>
          </div>
        </div>
      )}
      <div className={order ? 'ops-tiles ops-tiles-custom' : 'ops-tiles'} data-custom={order ? 'true' : 'false'}
        style={{ display: 'flex', flexDirection: 'column', gap: '32px' }}>
        {children}
      </div>
    </>
  )
}
