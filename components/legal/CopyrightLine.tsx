import { useTranslations } from 'next-intl'

// Kevin 2026-12-29: a small copyright line on the sign-in pages and the guest pages (see LICENSE).
export default function CopyrightLine() {
  const t = useTranslations('copyright')
  return (
    <p data-testid="copyright-line" style={{ margin: 0, padding: 'var(--space-4) var(--space-3)', textAlign: 'center', fontSize: 12, color: 'rgb(var(--muted))' }}>
      {t('notice', { year: 2026 })}
    </p>
  )
}
