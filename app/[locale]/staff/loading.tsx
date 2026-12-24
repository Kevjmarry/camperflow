// Speed (Kevin 2026-12-24): a light outline right after a menu tap, while the next page loads,
// so a click never looks like nothing happened. No data, no text: grey blocks only.

const bar = (w: string, h: number): React.CSSProperties => ({
  width: w, height: h, borderRadius: 8, background: 'rgb(var(--muted) / 0.12)',
})

export default function StaffLoading() {
  return (
    <div data-testid="staff-loading" aria-busy="true" aria-live="polite"
      style={{ maxWidth: 1400, margin: '0 auto', padding: 'var(--space-4)', display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
      <style>{`@keyframes cf-pulse { 0%, 100% { opacity: 1 } 50% { opacity: .55 } } [data-testid="staff-loading"] > div { animation: cf-pulse 1.2s ease-in-out infinite }`}</style>
      <div style={bar('40%', 28)} />
      <div style={bar('100%', 120)} />
      <div style={bar('100%', 220)} />
    </div>
  )
}
