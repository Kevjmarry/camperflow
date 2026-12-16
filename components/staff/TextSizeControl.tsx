'use client'

import { useEffect, useState } from 'react'
import { useTranslations } from 'next-intl'
import { readTextSize, saveTextSize, type TextSizeLevel } from '@/lib/ui/textSize'

const LABELS = ['textSizeNormal', 'textSizeLarge', 'textSizeXLarge'] as const

// A− [size] A+ row for the company menu (desktop) and the More sheet (phones).
export default function TextSizeControl({ fontSize = 14 }: { fontSize?: number }) {
  const t = useTranslations('staff.nav')
  // Only shown inside an opened menu, so it never renders on the server.
  const [level, setLevel] = useState<TextSizeLevel>(() => (typeof window === 'undefined' ? 0 : readTextSize()))

  useEffect(() => {
    const sync = () => setLevel(readTextSize())
    window.addEventListener('cf-text-size', sync)
    window.addEventListener('storage', sync)
    return () => { window.removeEventListener('cf-text-size', sync); window.removeEventListener('storage', sync) }
  }, [])

  const set = (l: TextSizeLevel) => { setLevel(l); saveTextSize(l) }
  const btn = (disabled: boolean): React.CSSProperties => ({
    minWidth: 44, minHeight: 44, borderRadius: 'var(--radius)',
    border: '1px solid rgb(var(--border))', background: 'rgb(var(--surface))',
    color: disabled ? 'rgb(var(--muted))' : 'rgb(var(--text))', opacity: disabled ? 0.45 : 1,
    cursor: disabled ? 'default' : 'pointer', fontWeight: 700, fontSize,
  })

  return (
    <div data-testid="text-size" data-level={level} role="group" aria-label={t('textSize')}
      style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', padding: 'var(--space-2) var(--space-4)' }}>
      <span style={{ fontSize, color: 'rgb(var(--muted))', flex: 1, whiteSpace: 'nowrap' }}>{t('textSize')}</span>
      <button type="button" data-testid="text-size-down" aria-label={t('textSmaller')} disabled={level === 0}
        onClick={() => set((level - 1) as TextSizeLevel)} style={btn(level === 0)}>A−</button>
      <span data-testid="text-size-label" aria-live="polite" style={{ fontSize: fontSize - 1, minWidth: 72, textAlign: 'center', whiteSpace: 'nowrap' }}>{t(LABELS[level])}</span>
      <button type="button" data-testid="text-size-up" aria-label={t('textLarger')} disabled={level === 2}
        onClick={() => set((level + 1) as TextSizeLevel)} style={{ ...btn(level === 2), fontSize: fontSize + 3 }}>A+</button>
    </div>
  )
}
