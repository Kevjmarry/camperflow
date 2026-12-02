'use client';

import { useTranslations } from 'next-intl';

type UnsavedChangesModalProps = {
  isOpen: boolean;
  retrying: boolean;
  onRetry: () => void;
  onCompleteAnyway: () => void;
  onCancel: () => void;
};

/**
 * Shown when the user tries to complete a handover/return while some autosaves
 * are in an error state. Once completed, migration 080 locks the checklist, so
 * unsaved changes could not be written afterwards.
 */
export default function UnsavedChangesModal({
  isOpen,
  retrying,
  onRetry,
  onCompleteAnyway,
  onCancel,
}: UnsavedChangesModalProps) {
  const t = useTranslations('checklistDetail');

  if (!isOpen) return null;

  const secondaryButton = {
    width: '100%',
    padding: '10px',
    fontSize: '14px',
    fontWeight: 500,
    borderRadius: '6px',
    border: '1px solid rgb(var(--border))',
    backgroundColor: 'rgb(var(--surface))',
    color: 'rgb(var(--text))',
    cursor: retrying ? 'default' : 'pointer',
  } as const;

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0,0,0,0.5)',
        zIndex: 50,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '16px',
      }}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        data-testid="unsaved-changes-modal"
        className="surface"
        style={{
          width: '100%',
          maxWidth: '400px',
          padding: '24px',
          borderRadius: '10px',
          display: 'flex',
          flexDirection: 'column',
          gap: '16px',
        }}
      >
        <div>
          <h2 style={{ fontSize: '17px', fontWeight: 700, color: 'rgb(var(--text))', margin: '0 0 6px' }}>
            {t('unsavedTitle')}
          </h2>
          <p style={{ fontSize: '14px', color: 'rgb(var(--muted))', margin: 0 }}>
            {t('unsavedBody')}
          </p>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          <button
            type="button"
            onClick={onRetry}
            disabled={retrying}
            className="btn btn-primary"
            style={{ width: '100%', padding: '10px', fontSize: '14px', fontWeight: 600 }}
          >
            {retrying ? t('saving') : t('unsavedRetry')}
          </button>
          <button type="button" onClick={onCompleteAnyway} disabled={retrying} style={secondaryButton}>
            {t('unsavedCompleteAnyway')}
          </button>
          <button type="button" onClick={onCancel} disabled={retrying} style={secondaryButton}>
            {t('cancel')}
          </button>
        </div>
      </div>
    </div>
  );
}
