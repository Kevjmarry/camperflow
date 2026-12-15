'use client';

import { useSyncExternalStore } from 'react';
import { useTranslations } from 'next-intl';
import { subscribeGuestOutbox, getGuestOutboxState, getGuestOutboxServerState, dismissGuestFailures } from '@/lib/offline/guestOutbox';

/** What the guest saved with no signal and is still waiting to be sent, or was refused later. */
export default function GuestOfflineBar() {
  const t = useTranslations('guestOffline');
  const s = useSyncExternalStore(subscribeGuestOutbox, getGuestOutboxState, getGuestOutboxServerState);
  const waiting = s.actions.length;
  if (waiting === 0 && s.failed === 0) return null;
  const box = (tone: 'warning' | 'error'): React.CSSProperties => ({
    margin: '0 0 var(--space-3)', padding: '10px 14px', borderRadius: 8, fontSize: 14,
    border: `1px solid rgb(var(--${tone}) / 0.4)`, background: `rgb(var(--${tone}) / 0.08)`, color: `rgb(var(--${tone}))`,
    display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap',
  });
  return (
    <>
      {waiting > 0 && (
        <div role="status" data-testid="guest-offline-bar" data-count={waiting} data-state={s.syncing ? 'syncing' : 'waiting'} style={box('warning')}>
          {s.syncing ? t('syncing', { count: waiting }) : t('waiting', { count: waiting })}
        </div>
      )}
      {s.failed > 0 && (
        <div role="alert" data-testid="guest-offline-failed" style={box('error')}>
          <span style={{ flex: 1, minWidth: 200 }}>{t('failed', { count: s.failed })}</span>
          <button type="button" className="btn btn-secondary" onClick={dismissGuestFailures}>{t('dismiss')}</button>
        </div>
      )}
    </>
  );
}
