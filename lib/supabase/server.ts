import { createServerClient, type CookieOptions } from '@supabase/ssr';
import { createClient as createSupabaseClient } from '@supabase/supabase-js';
import { cookies } from 'next/headers';
import { cache } from 'react';
import { requestOnce } from '@/lib/server/requestOnce';

/**
 * Create a Supabase client for use in Server Components, Server Actions, and Route Handlers
 * This replaces the deprecated @supabase/auth-helpers-nextjs
 */
async function rawClient() {
  const cookieStore = await cookies();

  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options }) =>
              cookieStore.set(name, value, options)
            );
          } catch {
            // The `setAll` method was called from a Server Component.
            // This can be ignored if you have middleware refreshing
            // user sessions.
          }
        },
      },
    }
  );
}

// Speed (Kevin 2026-12-24): a page render made up to ~10 login checks (each loader asks again).
// Within one server render they now share one answer (React cache); in route handlers and server
// actions cache() does nothing, so every call still checks for itself, unless the route wraps its
// work in withRequestOnce() (2026-12-25: /api/staff/ops-snapshot), then it is checked once.
const userOnce = cache(() => requestOnce('auth:getUser', async () => (await rawClient()).auth.getUser()));

/**
 * Create a Supabase client for use in Server Components, Server Actions, and Route Handlers
 */
export async function createClient() {
  const client = await rawClient();
  const own = client.auth.getUser.bind(client.auth);
  client.auth.getUser = ((jwt?: string) => (jwt ? own(jwt) : userOnce())) as typeof client.auth.getUser;
  return client;
}

/** Service-role client — bypasses RLS. Use only in server-side cron/internal routes. */
export function createServiceClient() {
  return createSupabaseClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
  );
}