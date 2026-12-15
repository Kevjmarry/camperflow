'use client';

import { useEffect } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { createClient } from '@/lib/supabase/client';
import { getUserIdOffline } from '@/lib/offline/outbox';

const WARM_KEY = 'cf-offline-warm-at';
const WARM_EVERY_MS = 15 * 60 * 1000;

/**
 * Tells the service worker who is signed in (another user's saved pages are wiped), and
 * asks it to save Operations plus today's and tomorrow's handover and return checklists,
 * so they open on this device with no connection.
 */
export default function OfflinePagesSync() {
  const locale = useLocale();
  const t = useTranslations('offlinePages');

  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    let cancelled = false;
    (async () => {
      const reg = await Promise.race([
        navigator.serviceWorker.ready,
        new Promise<null>((r) => setTimeout(() => r(null), 10_000)),
      ]);
      const sw = reg?.active;
      if (!sw || cancelled) return;
      const userId = await getUserIdOffline(createClient());
      if (!userId || cancelled) return;
      sw.postMessage({
        type: 'cf-identity',
        userId,
        texts: { title: t('title'), body: t('body'), saved: t('saved'), retry: t('retry'), operations: t('operations'), checklist: t('checklist') },
      });

      if (!navigator.onLine) return;
      const last = Number(sessionStorage.getItem(WARM_KEY) ?? 0);
      if (Date.now() - last < WARM_EVERY_MS) return;
      sessionStorage.setItem(WARM_KEY, String(Date.now()));
      const res = await fetch('/api/staff/offline-checklists', { cache: 'no-store' }).catch(() => null);
      if (!res?.ok || cancelled) return;
      const { checklists } = (await res.json()) as {
        checklists: { id: string; stage: 'handover' | 'return'; vehicle: string | null; customer: string | null; at: string | null }[];
      };
      const when = (at: string | null) =>
        at ? new Date(at).toLocaleString(locale, { weekday: 'short', hour: '2-digit', minute: '2-digit' }) : '';
      sw.postMessage({
        type: 'cf-warm',
        pages: [
          { path: `/${locale}/staff/operations`, label: t('operations') },
          ...checklists.map((c) => ({
            path: `/${locale}/staff/checklists/${c.id}`,
            label: [t(c.stage), c.vehicle, c.customer, when(c.at)].filter(Boolean).join(' · '),
          })),
        ],
      });
    })().catch(() => {});
    return () => { cancelled = true; };
  }, [locale, t]);

  return null;
}
