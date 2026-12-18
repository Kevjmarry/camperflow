'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';

// In-app replacement for window.confirm() (Epic's Cowork check, 2026-12-17): the browser's own box
// looks foreign, can be blocked, and can't be styled or tested like the rest of the app.
// Usage: const [confirmDialog, askConfirm] = useConfirm(); … if (!(await askConfirm(text))) return;
// and render {confirmDialog} once in the page.

type Pending = { message: string; danger: boolean; resolve: (ok: boolean) => void };

export function useConfirm(): [ReactNode, (message: string, opts?: { danger?: boolean }) => Promise<boolean>] {
  const t = useTranslations('confirmDialog');
  const [pending, setPending] = useState<Pending | null>(null);
  const okRef = useRef<HTMLButtonElement>(null);

  const ask = useCallback((message: string, opts?: { danger?: boolean }) =>
    new Promise<boolean>((resolve) => setPending({ message, danger: !!opts?.danger, resolve })), []);

  const close = useCallback((ok: boolean) => {
    setPending((p) => { p?.resolve(ok); return null; });
  }, []);

  useEffect(() => {
    if (!pending) return;
    okRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pending, close]);

  const dialog = pending ? (
    <div role="dialog" aria-modal="true" aria-labelledby="cf-confirm-text" data-testid="confirm-dialog"
      onClick={(e) => { if (e.target === e.currentTarget) close(false); }}
      style={{ position: 'fixed', inset: 0, zIndex: 1100, background: 'rgb(0 0 0 / 0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 'var(--space-4)' }}>
      <div className="surface" style={{ width: '100%', maxWidth: 440, padding: 'var(--space-5)', display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
        <p id="cf-confirm-text" style={{ margin: 0, whiteSpace: 'pre-line' }}>{pending.message}</p>
        <div style={{ display: 'flex', gap: 'var(--space-2)', justifyContent: 'flex-end', flexWrap: 'wrap' }}>
          <button type="button" className="btn btn-secondary" data-testid="confirm-cancel" onClick={() => close(false)}>{t('cancel')}</button>
          <button type="button" ref={okRef} className={pending.danger ? 'btn btn-danger' : 'btn btn-primary'} data-testid="confirm-ok" onClick={() => close(true)}>{t('ok')}</button>
        </div>
      </div>
    </div>
  ) : null;

  return [dialog, ask];
}
