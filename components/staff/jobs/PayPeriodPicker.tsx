'use client'

import { useTranslations } from 'next-intl'
import { PAY_PERIODS, payPeriod, shiftPayPeriod, type PayPeriodKind } from '@/lib/staff/jobPay'

// Cleaning pay (240): week / month / season / custom, with ‹ › to step through periods.

export type PayRange = { kind: PayPeriodKind; from: string; to: string }

export default function PayPeriodPicker({ value, onChange, today, testid }: {
  value: PayRange; onChange: (r: PayRange) => void; today: string; testid: string
}) {
  const t = useTranslations('jobPay')
  const row: React.CSSProperties = { display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', alignItems: 'center' }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }} data-testid={testid}>
      <div style={row} role="group" aria-label={t('periodLabel')}>
        {PAY_PERIODS.map((k) => (
          <button key={k} type="button" className={value.kind === k ? 'btn btn-secondary' : 'btn'} aria-pressed={value.kind === k}
            data-testid={`${testid}-${k}`}
            onClick={() => onChange(k === 'custom' ? { ...value, kind: 'custom' } : { kind: k, ...payPeriod(k, today) })}>
            {t(`period.${k}`)}
          </button>
        ))}
      </div>
      <div style={row}>
        {value.kind !== 'custom' && (
          <button type="button" className="btn" aria-label={t('previous')} data-testid={`${testid}-prev`}
            onClick={() => onChange({ kind: value.kind, ...shiftPayPeriod(value.kind as Exclude<PayPeriodKind, 'custom'>, value.from, -1) })}>‹</button>
        )}
        <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 14 }}>
          {t('from')}
          <input className="input" type="date" required value={value.from} data-date-range="pay-period" data-testid={`${testid}-from`}
            onChange={(e) => e.target.value && onChange({ kind: 'custom', from: e.target.value, to: value.to < e.target.value ? e.target.value : value.to })} />
        </label>
        <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 14 }}>
          {t('to')}
          <input className="input" type="date" required value={value.to} data-date-range="pay-period" data-testid={`${testid}-to`}
            onChange={(e) => e.target.value && onChange({ kind: 'custom', from: value.from > e.target.value ? e.target.value : value.from, to: e.target.value })} />
        </label>
        {value.kind !== 'custom' && (
          <button type="button" className="btn" aria-label={t('next')} data-testid={`${testid}-next`}
            onClick={() => onChange({ kind: value.kind, ...shiftPayPeriod(value.kind as Exclude<PayPeriodKind, 'custom'>, value.from, 1) })}>›</button>
        )}
      </div>
      {value.kind === 'season' && <p style={{ margin: 0, fontSize: 12, color: 'rgb(var(--muted))' }}>{t('seasonNote')}</p>}
    </div>
  )
}
