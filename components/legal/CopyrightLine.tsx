import { useTranslations } from 'next-intl'

// Kevin 2026-12-29: a small copyright line on the sign-in pages and the guest pages (see LICENSE).
// `text` lets a server layout pass the line already translated for its own locale.
export default function CopyrightLine({ text }: { text?: string }) {
  const t = useTranslations('copyright')
  return (
    <p data-testid="copyright-line" style={{ margin: 0, padding: 'var(--space-4) var(--space-3)', textAlign: 'center', fontSize: 12, color: 'rgb(var(--muted))' }}>
      {text ?? t('notice', { year: 2026 })}
    </p>
  )
}
