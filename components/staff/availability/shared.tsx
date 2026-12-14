// Staff availability (177): colours and legend shared by the staff calendar and the team grid.

export const STATE_COLORS: Record<string, string> = {
  off: 'rgb(220 38 38 / 0.22)', part: 'rgb(234 179 8 / 0.30)', pending: 'rgb(59 130 246 / 0.20)', free: 'transparent',
}

export function Legend({ t }: { t: (k: string) => string }) {
  return (
    <div style={{ display: 'flex', gap: 'var(--space-3)', flexWrap: 'wrap', fontSize: 12, color: 'rgb(var(--muted))' }}>
      {(['off', 'part', 'pending'] as const).map((s) => (
        <span key={s} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <span style={{ width: 12, height: 12, borderRadius: 3, background: STATE_COLORS[s], border: '1px solid rgb(var(--border))' }} />{t(`state.${s}`)}
        </span>
      ))}
    </div>
  )
}
