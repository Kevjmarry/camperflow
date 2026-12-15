'use client';

import { useEffect } from 'react';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { createClient } from '@/lib/supabase/client';
import { startGuestOutboxAutoSync } from '@/lib/offline/guestOutbox';

const GUEST_PATH = /^\/[a-z]{2}\/guest(\/|$)/;

/**
 * Sends anything the guest saved with no signal (lib/offline/guestOutbox), and asks the
 * service worker to keep this page and the portal pages it links to (same booking link only),
 * so emergency numbers, return instructions and the rest open abroad without signal.
 */
export default function GuestOfflineSync() {
  const pathname = usePathname();
  const t = useTranslations('guestOffline');

  useEffect(() => { startGuestOutboxAutoSync(createClient()); }, []);

  useEffect(() => {
    if (!('serviceWorker' in navigator) || !navigator.onLine) return;
    const timer = setTimeout(async () => {
      const reg = await Promise.race([navigator.serviceWorker.ready, new Promise<null>((r) => setTimeout(() => r(null), 10_000))]);
      const sw = reg?.active;
      const here = new URL(window.location.href);
      const token = here.searchParams.get('token');
      if (!sw || !token) return;
      const pages = new Map<string, string>();
      const clean = (s: string | null | undefined) => (s ?? '').trim().replace(/\s+/g, ' ').slice(0, 60);
      pages.set(here.pathname + here.search, clean(document.querySelector('h1')?.textContent));
      document.querySelectorAll<HTMLAnchorElement>('a[href]').forEach((a) => {
        const u = new URL(a.href, here.origin);
        if (u.origin !== here.origin || !GUEST_PATH.test(u.pathname) || u.searchParams.get('token') !== token) return;
        const key = u.pathname + u.search;
        if (!pages.has(key)) pages.set(key, clean(a.textContent));
      });
      sw.postMessage({
        type: 'cf-guest-warm',
        texts: { title: t('title'), body: t('body'), saved: t('saved'), retry: t('retry') },
        pages: [...pages].map(([url, label]) => ({ url, label: label || null })),
      });
    }, 1_500);
    return () => clearTimeout(timer);
  }, [pathname, t]);

  return null;
}
