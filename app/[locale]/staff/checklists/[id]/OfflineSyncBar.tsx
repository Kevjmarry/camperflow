'use client';

import { useSyncExternalStore } from 'react';
import { useTranslations } from 'next-intl';
import { hint } from '@/lib/ui/hint';
import { subscribeOutbox, getOutboxState, getOutboxServerState, pendingFor, dismissFailures } from '@/lib/offline/outbox';

/**
 * Shows what this checklist has saved on the device while there is no connection,
 * a completion that waits for those changes, and changes the server later refused.
 */
export default function OfflineSyncBar({ scope, holding, onCancelHold }: {
  scope: string;
  holding: boolean;
  onCancelHold: () => void;
}) {
  const t = useTranslations('checklistDetail.offline');
  const th = useTranslations('hints');
  const s = useSyncExternalStore(subscribeOutbox, getOutboxState, getOutboxServerState);
  const waiting = pendingFor(scope, s).length;
  const failed = s.failures.filter((f) => f.scope === scope).length;
  if (waiting === 0 && failed === 0 && !holding) return null;

  const box = (tone: 'warning' | 'error'): React.CSSProperties => ({
    marginBottom: '12px',
    padding: '10px 14px',
    borderRadius: '6px',
    border: `1px solid rgb(var(--${tone}) / 0.4)`,
    backgroundColor: `rgb(var(--${tone}) / 0.08)`,
    color: `rgb(var(--${tone}))`,
    display: 'flex',
    alignItems: 'center',
    gap: '10px',
    flexWrap: 'wrap',
    fontSize: '13px',
  });

  return (
    <>
      {waiting > 0 && (
        <div data-testid="offline-sync-bar" data-state={s.syncing ? 'syncing' : 'waiting'} data-count={waiting} role="status" style={box('warning')}>
          <span aria-hidden>⟳</span>
          <span>{s.syncing ? t('syncing', { count: waiting }) : t('waiting', { count: waiting })}</span>
        </div>
      )}
      {holding && (
        <div data-testid="offline-hold" role="status" style={box('warning')}>
          <span style={{ flex: 1, minWidth: 200 }}>{t('hold')}</span>
          <button type="button" className="btn btn-secondary" style={{ minHeight: 40 }} onClick={onCancelHold} {...hint(th('clHoldCancel'))}>{t('holdCancel')}</button>
        </div>
      )}
      {failed > 0 && (
        <div data-testid="offline-failed" role="alert" style={box('error')}>
          <span style={{ flex: 1, minWidth: 200 }}>{t('failed', { count: failed })}</span>
          <button type="button" className="btn btn-secondary" style={{ minHeight: 40 }} onClick={() => { void dismissFailures(scope); }}>{t('dismiss')}</button>
        </div>
      )}
    </>
  );
}
