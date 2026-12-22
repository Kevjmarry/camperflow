/** How long a widget request holds its dates (company_settings.request_hold_hours, migration 215). */
export const HOLD_HOURS_CHOICES = [24, 48, 72, 120, 168] as const
export const DEFAULT_HOLD_HOURS = 48

export function cleanHoldHours(v: unknown): number {
  const n = Number(v)
  return (HOLD_HOURS_CHOICES as readonly number[]).includes(n) ? n : DEFAULT_HOLD_HOURS
}

/** "48 hours" / "5 days", with the holdTime messages (t from useTranslations/getTranslations('holdTime')). */
export function holdPhrase(t: (key: 'hours' | 'days', values: { n: number }) => string, hours: number): string {
  const h = cleanHoldHours(hours)
  return h >= 120 ? t('days', { n: h / 24 }) : t('hours', { n: h })
}
