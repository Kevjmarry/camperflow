import fs from 'fs';
import { createServerClient } from '@supabase/ssr';

// Keeps the saved staff login (tests/e2e/.auth/staff.json) fresh during long runs.
// auth.setup.ts signs in once and saves cookies that last 1 hour; the WebKit run now takes longer,
// so every page test after the first hour landed on the login screen. Each test opens its browser
// context from this file, so replacing it mid-run gives later tests a fresh login.
// Runs only inside Playwright test workers (TEST_WORKER_INDEX): every 5 minutes it checks the
// Supabase cookies' expiry; within 15 minutes of it, it signs in again from Node the same way the
// setup does (password from the e2e env, never typed into a browser) and swaps only the Supabase
// cookies (sb-…), keeping the Vercel bypass cookie. The demo-company check already ran in setup
// with the same login.

type Cookie = { name: string; value: string; domain: string; path: string; expires: number; httpOnly: boolean; secure: boolean; sameSite: 'Strict' | 'Lax' | 'None' };
type State = { cookies: Cookie[]; origins: unknown[] };

const CHECK_MS = 5 * 60_000;
const MARGIN_S = 15 * 60;

const isSupabase = (c: Cookie) => c.name.startsWith('sb-');

async function refresh(file: string): Promise<void> {
  if (!fs.existsSync(file)) return;
  const state = JSON.parse(fs.readFileSync(file, 'utf8')) as State;
  const sb = state.cookies.filter(isSupabase);
  if (!sb.length) return;
  const expires = Math.min(...sb.map((c) => c.expires).filter((e) => e > 0));
  if (!Number.isFinite(expires) || expires - Date.now() / 1000 > MARGIN_S) return;

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const email = process.env.E2E_STAFF_EMAIL;
  const password = process.env.E2E_STAFF_PASSWORD;
  if (!url || !anon || !email || !password) return;

  const jar = new Map<string, string>();
  const supabase = createServerClient(url, anon, {
    cookies: {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      setAll: (cookies) => {
        for (const { name, value } of cookies) {
          if (value) jar.set(name, value);
          else jar.delete(name);
        }
      },
    },
  });
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error || !jar.size) throw new Error(`sign-in failed: ${error?.message ?? 'no cookies'}`);

  const { domain, secure } = sb[0];
  const fresh: Cookie[] = [...jar].map(([name, value]) => ({
    name, value, domain, path: '/', expires: Math.floor(Date.now() / 1000) + 3600, httpOnly: false, secure, sameSite: 'Lax',
  }));
  const next: State = { ...state, cookies: [...state.cookies.filter((c) => !isSupabase(c)), ...fresh] };
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2));
  fs.renameSync(tmp, file);
  console.log('[e2e] staff login renewed for the rest of the run');
}

export function startSessionRefresh(file: string): void {
  if (!process.env.TEST_WORKER_INDEX) return;
  const g = globalThis as { __cfSessionRefresh?: boolean };
  if (g.__cfSessionRefresh) return;
  g.__cfSessionRefresh = true;
  let running = false;
  const tick = () => {
    if (running) return;
    running = true;
    refresh(file)
      .catch((e) => console.warn(`[e2e] staff login renewal failed: ${e instanceof Error ? e.message : e}`))
      .finally(() => { running = false; });
  };
  tick();
  setInterval(tick, CHECK_MS).unref();
}
