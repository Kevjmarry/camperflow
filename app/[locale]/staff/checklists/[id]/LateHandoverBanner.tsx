'use client';

import { useTranslations } from 'next-intl';

interface LateHandoverBannerProps {
  reason: string;
  onReasonChange: (value: string) => void;
  readOnly: boolean;
  highlight: boolean;
}

/** Shown on a handover-stage checklist whose pickup day is over (missed handover). */
export default function LateHandoverBanner({ reason, onReasonChange, readOnly, highlight }: LateHandoverBannerProps) {
  const t = useTranslations('checklistDetail');

  return (
    <div
      data-testid="late-handover-banner"
      style={{
        padding: '14px 16px',
        borderRadius: '8px',
        border: `1.5px solid ${highlight ? '#dc2626' : '#f59e0b'}`,
        backgroundColor: '#fffbeb',
        color: '#78350f',
      }}
    >
      <div style={{ fontWeight: 700, fontSize: '14px' }}>{t('lateHandoverTitle')}</div>
      <p style={{ margin: '6px 0 10px', fontSize: '13px', lineHeight: 1.5 }}>{t('lateHandoverBody')}</p>
      <label htmlFor="late-handover-reason" style={{ display: 'block', fontSize: '13px', fontWeight: 600, marginBottom: '4px' }}>
        {t('lateHandoverReasonLabel')}
      </label>
      <textarea
        id="late-handover-reason"
        data-testid="late-handover-reason"
        value={reason}
        onChange={(e) => onReasonChange(e.target.value)}
        readOnly={readOnly}
        rows={2}
        placeholder={t('lateHandoverReasonPlaceholder')}
        style={{
          width: '100%',
          boxSizing: 'border-box',
          padding: '8px 10px',
          fontSize: '14px',
          borderRadius: '6px',
          border: `1px solid ${highlight ? '#dc2626' : '#d6d3d1'}`,
          background: '#fff',
          color: '#1c1917',
          resize: 'vertical',
        }}
      />
    </div>
  );
}
