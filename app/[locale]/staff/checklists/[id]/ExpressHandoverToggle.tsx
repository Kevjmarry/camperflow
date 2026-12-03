'use client';

import { useTranslations } from 'next-intl';

interface ExpressHandoverToggleProps {
  enabled: boolean;
  onToggle: (next: boolean) => void;
  reason: string;
  onReasonChange: (value: string) => void;
  /** Checklist completed / locked / offline: show the recorded state only. */
  readOnly: boolean;
  highlight: boolean;
}

/**
 * Express handover: the inspection rows become optional (they stay unticked) and the
 * hospitality tour is hidden. Vehicle data, photos, office checks and documents/keys
 * stay required. A reason is required and saved with the booking.
 */
export default function ExpressHandoverToggle({
  enabled,
  onToggle,
  reason,
  onReasonChange,
  readOnly,
  highlight,
}: ExpressHandoverToggleProps) {
  const t = useTranslations('checklistDetail');

  if (readOnly && !enabled) return null;

  return (
    <div
      data-testid="express-handover"
      style={{
        padding: '12px 16px',
        borderRadius: '8px',
        border: `1.5px solid ${highlight ? '#dc2626' : enabled ? 'rgb(var(--brand))' : 'rgb(var(--border))'}`,
        backgroundColor: enabled ? 'rgb(var(--brand) / 0.05)' : 'rgb(var(--surface))',
      }}
    >
      {readOnly ? (
        <div style={{ fontWeight: 700, fontSize: '14px', color: 'rgb(var(--text))' }} data-testid="express-handover-badge">
          ⚡ {t('expressHandoverBadge')}
        </div>
      ) : (
        <label
          htmlFor="express-handover-switch"
          style={{ display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer' }}
        >
          <input
            id="express-handover-switch"
            data-testid="express-handover-switch"
            type="checkbox"
            checked={enabled}
            onChange={(e) => onToggle(e.target.checked)}
            style={{ width: '18px', height: '18px', accentColor: 'rgb(var(--brand))', flexShrink: 0 }}
          />
          <span>
            <span style={{ display: 'block', fontWeight: 700, fontSize: '14px', color: 'rgb(var(--text))' }}>
              ⚡ {t('expressHandoverTitle')}
            </span>
            <span style={{ display: 'block', fontSize: '12px', color: 'rgb(var(--muted))', lineHeight: 1.5 }}>
              {t('expressHandoverHint')}
            </span>
          </span>
        </label>
      )}

      {enabled && (
        <div style={{ marginTop: '10px' }}>
          <label
            htmlFor="express-handover-reason"
            style={{ display: 'block', fontSize: '13px', fontWeight: 600, marginBottom: '4px', color: 'rgb(var(--text))' }}
          >
            {t('expressHandoverReasonLabel')}
          </label>
          <textarea
            id="express-handover-reason"
            data-testid="express-handover-reason"
            value={reason}
            onChange={(e) => onReasonChange(e.target.value)}
            readOnly={readOnly}
            rows={2}
            placeholder={t('expressHandoverReasonPlaceholder')}
            style={{
              width: '100%',
              boxSizing: 'border-box',
              padding: '8px 10px',
              fontSize: '14px',
              borderRadius: '6px',
              border: `1px solid ${highlight ? '#dc2626' : 'rgb(var(--border))'}`,
              background: 'rgb(var(--surface))',
              color: 'rgb(var(--text))',
              resize: 'vertical',
            }}
          />
        </div>
      )}
    </div>
  );
}
