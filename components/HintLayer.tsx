'use client'

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { screenPxPerCssPx } from '@/lib/ui/textSize'
import { loadHelper, useHelper } from '@/lib/helper/store'

// Button hints (Kevin 2026-12-29): any element with data-hint="…" explains what it does.
//   computer: hover ~0.5 s (or keyboard focus) shows the hint
//   phone:    press and hold ~0.5 s shows the hint, and the button does NOT fire
// One layer for the whole staff app; buttons only carry the text (see lib/ui/hint.ts, which also
// gives screen readers the same text as aria-description).

const DELAY = 500
const MOVE_CANCEL = 10

// The bubble sits fully above the button (or below when there's no room above), never over it.
type Rect = { left: number; top: number; right: number; bottom: number }
type Shown = { text: string; rect: Rect }
const GAP = 8

export default function HintLayer() {
  const [shown, setShown] = useState<Shown | null>(null)
  const [pos, setPos] = useState<{ left: number; top: number; below: boolean } | null>(null)
  const bubble = useRef<HTMLDivElement | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const swallowClick = useRef<Element | null>(null)
  const press = useRef<{ x: number; y: number } | null>(null)
  // The last press: the long-press menu is blocked for touch only, so right-click still works on links.
  const lastPointer = useRef<string>('mouse')
  // The person's own switch (Tips menu, migration 235): off = no bubbles (screen readers still read the text).
  const helper = useHelper()
  const hintsOn = useRef(true)
  hintsOn.current = helper.hints
  useEffect(() => { void loadHelper() }, [])
  useEffect(() => { if (!helper.hints) setShown(null) }, [helper.hints])

  useEffect(() => {
    const target = (e: Event) => (e.target instanceof Element ? e.target.closest('[data-hint]') : null)
    const clear = () => { if (timer.current) clearTimeout(timer.current); timer.current = null }
    const hide = () => { clear(); setShown(null) }
    const show = (el: Element) => {
      if (!hintsOn.current) return
      const text = el.getAttribute('data-hint')
      if (!text) return
      const r = el.getBoundingClientRect()
      setPos(null)
      setShown({ text, rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom } })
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
      lastPointer.current = e.pointerType
      if (e.pointerType === 'mouse') { hide(); return }
      const el = target(e)
      if (!el) { if (hideTimer.current) { clearTimeout(hideTimer.current); hideTimer.current = null } setShown(null); return }
      clear()
      if (hideTimer.current) { clearTimeout(hideTimer.current); hideTimer.current = null }
      setShown(null)
      swallowClick.current = null
      press.current = { x: e.clientX, y: e.clientY }
      if (!hintsOn.current) return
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
    const menu = (e: Event) => { if (lastPointer.current !== 'mouse' && target(e)) e.preventDefault() }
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

  // Place once the bubble's size is known. Rectangles are in screen px; the staff app may be zoomed
  // (text size), so fixed positions are divided by the measured scale.
  useLayoutEffect(() => {
    if (!shown || !bubble.current) return
    const k = screenPxPerCssPx()
    const b = bubble.current.getBoundingClientRect()
    const vw = window.innerWidth, vh = window.innerHeight
    const r = shown.rect
    const below = r.top - GAP - b.height < GAP && r.bottom + GAP + b.height <= vh - GAP
    const top = below ? r.bottom + GAP : Math.max(GAP, r.top - GAP - b.height)
    const center = (r.left + r.right) / 2
    const left = Math.min(Math.max(GAP, center - b.width / 2), Math.max(GAP, vw - GAP - b.width))
    setPos({ left: left / k, top: top / k, below })
  }, [shown])

  return (
    <>
      {/* No text-selection / callout menu on press-and-hold. */}
      <style>{'[data-hint]{-webkit-touch-callout:none;-webkit-user-select:none;user-select:none}'}</style>
      {shown && (
        <div role="tooltip" data-testid="hint-bubble" ref={bubble} data-placement={pos ? (pos.below ? 'below' : 'above') : undefined}
          style={{
            position: 'fixed', zIndex: 10000, pointerEvents: 'none',
            left: pos?.left ?? 0, top: pos?.top ?? 0, visibility: pos ? 'visible' : 'hidden',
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
