'use client'

import { useEffect, useRef } from 'react'

// Digital contracts, tablet signing (PR C2): a drawing area for a signature (finger, pen or mouse).
// Reports a PNG data URL after each stroke, or null when cleared. No biometric data is kept: only
// the picture of the signature.

interface Props {
  label: string
  clearLabel: string
  onChange: (png: string | null) => void
  testId: string
  disabled?: boolean
}

const HEIGHT = 200

export default function SignaturePad({ label, clearLabel, onChange, testId, disabled }: Props) {
  const canvas = useRef<HTMLCanvasElement | null>(null)
  const drawing = useRef(false)
  const drew = useRef(false)
  const last = useRef<{ x: number; y: number } | null>(null)

  // Size the canvas to its box (sharp on high-density screens, capped to keep the PNG small).
  useEffect(() => {
    const c = canvas.current
    if (!c) return
    const ratio = Math.min(window.devicePixelRatio || 1, 2)
    const w = c.getBoundingClientRect().width || 600
    c.width = Math.round(w * ratio)
    c.height = Math.round(HEIGHT * ratio)
    const ctx = c.getContext('2d')
    if (!ctx) return
    ctx.scale(ratio, ratio)
    ctx.lineWidth = 2.5
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.strokeStyle = '#111'
  }, [])

  const point = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }

  function down(e: React.PointerEvent<HTMLCanvasElement>) {
    if (disabled) return
    e.preventDefault()
    e.currentTarget.setPointerCapture?.(e.pointerId)
    drawing.current = true
    last.current = point(e)
    const ctx = e.currentTarget.getContext('2d')
    if (ctx) { // a dot for a tap
      ctx.beginPath()
      ctx.arc(last.current.x, last.current.y, 1.2, 0, Math.PI * 2)
      ctx.fillStyle = '#111'
      ctx.fill()
    }
  }

  function move(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!drawing.current || !last.current) return
    e.preventDefault()
    const p = point(e)
    const ctx = e.currentTarget.getContext('2d')
    if (!ctx) return
    ctx.beginPath()
    ctx.moveTo(last.current.x, last.current.y)
    ctx.lineTo(p.x, p.y)
    ctx.stroke()
    last.current = p
    drew.current = true
  }

  function up() {
    if (!drawing.current) return
    drawing.current = false
    last.current = null
    if (drew.current && canvas.current) onChange(canvas.current.toDataURL('image/png'))
  }

  function clear() {
    const c = canvas.current
    c?.getContext('2d')?.clearRect(0, 0, c.width, c.height)
    drew.current = false
    onChange(null)
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <span style={{ fontSize: 13, color: 'rgb(var(--muted))' }}>{label}</span>
      <canvas
        ref={canvas}
        data-testid={testId}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        onPointerLeave={up}
        style={{
          width: '100%', height: HEIGHT, touchAction: 'none', background: '#fff', borderRadius: 8,
          border: '2px dashed rgb(var(--border))', cursor: disabled ? 'default' : 'crosshair',
        }}
      />
      <div>
        <button type="button" className="btn btn-secondary" data-testid={`${testId}-clear`} onClick={clear} disabled={disabled}>
          {clearLabel}
        </button>
      </div>
    </div>
  )
}
