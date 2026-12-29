'use client'

import { useEffect, useRef, useState } from 'react'

// Button hints (Kevin 2026-12-29): any element with data-hint="…" explains what it does.
//   computer: hover ~0.5 s (or keyboard focus) shows the hint
//   phone:    press and hold ~0.5 s shows the hint, and the button does NOT fire
// One layer for the whole staff app; buttons only carry the text (see lib/ui/hint.ts, which also
// gives screen readers the same text as aria-description).

const DELAY = 500
const MOVE_CANCEL = 10

type Shown = { text: string; x: number; y: number; below: boolean }

export default function HintLayer() {
  const [shown, setShown] = useState<Shown | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const swallowClick = useRef<Element | null>(null)
  const press = useRef<{ x: number; y: number } | null>(null)

  useEffect(() => {
    const target = (e: Event) => (e.target instanceof Element ? e.target.closest('[data-hint]') : null)
    const clear = () => { if (timer.current) clearTimeout(timer.current); timer.current = null }
    const hide = () => { clear(); setShown(null) }
    const show = (el: Element) => {
      const text = el.getAttribute('data-hint')
      if (!text) return
      const r = el.getBoundingClientRect()
      const below = r.top < 90
      setShown({ text, x: r.left + r.width / 2, y: below ? r.bottom + 8 : r.top - 8, below })
    }

    const over = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse') return
      const el = target(e)
      if (!el) return
      clear()
      timer.current = setTimeout(() => show(el), DELAY)
    }
    const out = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse') return
      const el = target(e)
      if (!el) return
      const to = e.relatedTarget instanceof Element ? e.relatedTarget.closest('[data-hint]') : null
      if (to !== el) hide()
    }
    const down = (e: PointerEvent) => {
      if (e.pointerType === 'mouse') { hide(); return }
      const el = target(e)
      if (!el) { if (hideTimer.current) { clearTimeout(hideTimer.current); hideTimer.current = null } setShown(null); return }
      clear()
      if (hideTimer.current) { clearTimeout(hideTimer.current); hideTimer.current = null }
      setShown(null)
      swallowClick.current = null
      press.current = { x: e.clientX, y: e.clientY }
      timer.current = setTimeout(() => {
        show(el)
        swallowClick.current = el
        if (hideTimer.current) clearTimeout(hideTimer.current)
        hideTimer.current = setTimeout(() => { hideTimer.current = null; setShown(null) }, 4000)
      }, DELAY)
    }
    const move = (e: PointerEvent) => {
      if (!press.current || e.pointerType === 'mouse') return
      if (Math.abs(e.clientX - press.current.x) > MOVE_CANCEL || Math.abs(e.clientY - press.current.y) > MOVE_CANCEL) {
        press.current = null
        clear()
      }
    }
    const up = () => { press.current = null; clear() }
    // After a press-and-hold the button must not fire.
    const click = (e: MouseEvent) => {
      const el = swallowClick.current
      if (el && e.target instanceof Node && el.contains(e.target)) {
        e.preventDefault()
        e.stopPropagation()
      }
      swallowClick.current = null
    }
    const menu = (e: Event) => { if (target(e)) e.preventDefault() }
    const focus = (e: FocusEvent) => {
      const el = target(e)
      if (el && el instanceof HTMLElement && el.matches(':focus-visible')) show(el)
    }
    const blur = (e: FocusEvent) => { if (target(e)) hide() }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') hide() }

    document.addEventListener('pointerover', over, true)
    document.addEventListener('pointerout', out, true)
    document.addEventListener('pointerdown', down, true)
    document.addEventListener('pointermove', move, true)
    document.addEventListener('pointerup', up, true)
    document.addEventListener('pointercancel', up, true)
    document.addEventListener('click', click, true)
    document.addEventListener('contextmenu', menu, true)
    document.addEventListener('focusin', focus, true)
    document.addEventListener('focusout', blur, true)
    document.addEventListener('keydown', key, true)
    window.addEventListener('scroll', hide, true)
    return () => {
      clear()
      if (hideTimer.current) clearTimeout(hideTimer.current)
      document.removeEventListener('pointerover', over, true)
      document.removeEventListener('pointerout', out, true)
      document.removeEventListener('pointerdown', down, true)
      document.removeEventListener('pointermove', move, true)
      document.removeEventListener('pointerup', up, true)
      document.removeEventListener('pointercancel', up, true)
      document.removeEventListener('click', click, true)
      document.removeEventListener('contextmenu', menu, true)
      document.removeEventListener('focusin', focus, true)
      document.removeEventListener('focusout', blur, true)
      document.removeEventListener('keydown', key, true)
      window.removeEventListener('scroll', hide, true)
    }
  }, [])

  return (
    <>
      {/* No text-selection / callout menu on press-and-hold. */}
      <style>{'[data-hint]{-webkit-touch-callout:none;-webkit-user-select:none;user-select:none}'}</style>
      {shown && (
        <div role="tooltip" data-testid="hint-bubble"
          style={{
            position: 'fixed', zIndex: 10000, pointerEvents: 'none',
            left: `clamp(8px, ${shown.x}px - 140px, calc(100vw - 288px))`,
            top: shown.y, transform: shown.below ? undefined : 'translateY(-100%)',
            width: 280, maxWidth: 'calc(100vw - 16px)', boxSizing: 'border-box',
            padding: '8px 10px', borderRadius: 8, fontSize: 13, lineHeight: 1.4,
            background: 'rgb(var(--text))', color: 'rgb(var(--surface))',
            boxShadow: '0 4px 16px rgb(0 0 0 / 0.25)',
          }}>
          {shown.text}
        </div>
      )}
    </>
  )
}
