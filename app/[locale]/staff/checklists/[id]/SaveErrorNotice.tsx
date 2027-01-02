'use client';

import { useTranslations } from 'next-intl';
import { hint } from '@/lib/ui/hint';

type SaveErrorNoticeProps = {
  onRetry: () => void;
  /** Optional override; defaults to the short "Not saved" label. */
  message?: string;
};

/** Inline "Not saved — Retry" indicator for a failed checklist autosave. */
export default function SaveErrorNotice({ onRetry, message }: SaveErrorNoticeProps) {
  const t = useTranslations('checklistDetail');
  const th = useTranslations('hints');
  return (
    <div
      role="alert"
      data-testid="save-error-notice"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: '8px',
        flexWrap: 'wrap',
        marginTop: '6px',
        fontSize: '13px',
        fontWeight: 500,
        color: 'rgb(var(--error))',
      }}
    >
      <span>{message ?? t('notSaved')}</span>
      <button
        type="button"
        onClick={onRetry}
        {...hint(th('clSaveRetry'))}
        style={{
          padding: '2px 10px',
          fontSize: '13px',
          fontWeight: 600,
          borderRadius: '6px',
          border: '1px solid currentColor',
          backgroundColor: 'transparent',
          color: 'inherit',
          cursor: 'pointer',
        }}
      >
        {t('retry')}
      </button>
    </div>
  );
}
