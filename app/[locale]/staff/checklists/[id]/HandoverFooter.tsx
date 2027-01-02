'use client';

import { useTranslations } from 'next-intl';
import { hint } from '@/lib/ui/hint';

// Sticky finish bar (usability audit PR 3, Kevin 2026-12-31): the finish button of a handover or a
// return stays at the bottom of the screen with "N left". Tapping "N left" jumps to the next thing
// still missing; the error sits right above the button instead of at the end of a long page.
type HandoverFooterProps = {
  completing: boolean;
  blockedError: string | null;
  onComplete: () => void;
  /** Things still missing (from the same rules the finish button checks). */
  leftCount?: number;
  /** The first missing thing by name: the bar then says "Next: … · N left" (staff step plans, 2027-01-01). */
  nextLabel?: string;
  onJumpToMissing?: () => void;
  /** Button text; defaults to "Handover complete". */
  label?: string;
  testId?: string;
  errorTestId?: string;
};

export default function HandoverFooter({
  completing,
  blockedError,
  onComplete,
  leftCount = 0,
  nextLabel,
  onJumpToMissing,
  label,
  testId = 'handover-complete-button',
  errorTestId = 'handover-blocked-error',
}: HandoverFooterProps) {
  const t = useTranslations('checklistDetail');
  const th = useTranslations('hints');

  return (
    <>
      {/* Keeps the last section clear of the bar. */}
      <div aria-hidden style={{ height: '96px' }} />
      <style>{`
        .cf-finish-bar { bottom: calc(60px + env(safe-area-inset-bottom)); }
        @media (min-width: 768px) { .cf-finish-bar { bottom: 0; } }
      `}</style>
      <div
        className="cf-finish-bar"
        data-testid="checklist-finish-bar"
        data-left={leftCount}
        style={{
          position: 'fixed',
          left: 0,
          right: 0,
          zIndex: 40,
          background: 'rgb(var(--surface))',
          borderTop: '1px solid rgb(var(--border))',
          boxShadow: '0 -4px 12px rgb(0 0 0 / 0.08)',
          padding: '10px 16px',
        }}
      >
        <div style={{ maxWidth: '900px', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: '8px' }}>
          {blockedError && (
            <div
              role="alert"
              data-testid={errorTestId}
              style={{
                padding: '8px 12px',
                borderRadius: '6px',
                border: '1px solid #f87171',
                backgroundColor: '#fef2f2',
                color: '#991b1b',
                fontSize: '13px',
                fontWeight: 500,
              }}
            >
              ⚠️ {blockedError}
            </div>
          )}
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px', justifyContent: 'flex-end' }}>
            {leftCount > 0 && onJumpToMissing && (
              <button
                type="button"
                data-testid="checklist-left-jump"
                onClick={onJumpToMissing}
                {...hint(th('clLeftJump'))}
                style={{
                  marginRight: 'auto',
                  minHeight: '44px',
                  background: 'none',
                  border: 'none',
                  padding: '0 4px',
                  fontSize: '14px',
                  fontWeight: 600,
                  color: 'rgb(var(--brand))',
                  cursor: 'pointer',
                  textDecoration: 'underline',
                }}
              >
                {nextLabel ? t('finishBarNext', { what: nextLabel, count: leftCount }) : t('finishBarLeft', { count: leftCount })}
              </button>
            )}
            <button
              type="button"
              className="btn btn-primary"
              data-testid={testId}
              onClick={onComplete}
              {...hint(th('clFinish'))}
              disabled={completing}
              style={{
                padding: '12px 24px',
                fontSize: '15px',
                fontWeight: 700,
                minHeight: '44px',
                opacity: completing ? 0.6 : 1,
                cursor: completing ? 'not-allowed' : 'pointer',
              }}
            >
              {completing ? t('completing') : (label ?? t('handoverCompleteButton'))}
            </button>
          </div>
        </div>
      </div>
    </>
  );
}
