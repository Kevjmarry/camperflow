import { expect, type Browser } from '@playwright/test';
import { createServerClient } from '@supabase/ssr';
import { ALPINE_DEMO_ID, DEMO_COMPANY_ID, requireEnv } from './demo-guard';

// The non-manager demo login (Alpine Demo B only, secrets E2E_NONMANAGER_EMAIL / _PASSWORD), signed in
// from Node like auth.setup does; the browser gets only the session cookies. Same steps as
// staff-nav.spec.ts. Tests using it skip when the secrets are not set (the Alpine run).

export const hasNonManager = () => !!process.env.E2E_NONMANAGER_EMAIL && !!process.env.E2E_NONMANAGER_PASSWORD;

const NO_INSTALL_BANNER = () => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } };

export async function nonManagerPage(browser: Browser, baseURL: string, viewport: { width: number; height: number } | null) {
  const jar = new Map<string, string>();
  const supabase = createServerClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    cookies: {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      setAll: (cookies) => { for (const { name, value } of cookies) { if (value) jar.set(name, value); else jar.delete(name); } },
    },
  });
  const { data, error } = await supabase.auth.signInWithPassword({ email: process.env.E2E_NONMANAGER_EMAIL!, password: process.env.E2E_NONMANAGER_PASSWORD! });
  expect(error).toBeNull();
  const { data: p } = await supabase.from('staff_profiles').select('company_id, role, can_manage').eq('auth_user_id', data.user!.id).single();
  expect([ALPINE_DEMO_ID, DEMO_COMPANY_ID], 'the non-manager login must be in a demo company').toContain(p!.company_id);
  expect(p!.role === 'admin' || p!.can_manage, 'the login must not be a manager').toBe(false);

  const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  const ctx = await browser.newContext({ baseURL, viewport, storageState: { cookies: [], origins: [] } });
  if (bypass) {
    await ctx.request.get('/', { headers: { 'x-vercel-protection-bypass': bypass, 'x-vercel-set-bypass-cookie': 'true' }, maxRedirects: 0 });
  }
  const origin = new URL(baseURL);
  await ctx.addCookies([...jar].map(([name, value]) => ({
    name, value, domain: origin.hostname, path: '/', sameSite: 'Lax' as const,
    secure: origin.protocol === 'https:', httpOnly: false, expires: Math.floor(Date.now() / 1000) + 3600,
  })));
  await ctx.addInitScript(NO_INSTALL_BANNER);
  return { ctx, page: await ctx.newPage() };
}
