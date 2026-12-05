'use client'

import { useTranslations } from 'next-intl'
import type { Locale } from '@/i18n'

// One line under a save button: which languages were translated automatically, or that the
// automatic translation didn't work (the text itself is saved either way).

export default function TranslationStatus({ testId, filled, failed }: { testId: string; filled: Locale[]; failed: boolean }) {
  const t = useTranslations('autoTranslate')
  if (!failed && filled.length === 0) return null
  return (
    <p role="status" data-testid={testId} data-langs={filled.join(',')} data-failed={failed ? 'true' : 'false'}
      style={{ margin: 0, fontSize: '13px', color: failed ? 'rgb(var(--danger))' : 'rgb(var(--muted))' }}>
      {failed ? t('failed') : t('note', { langs: filled.map((l) => l.toUpperCase()).join(', ') })}
    </p>
  )
}
