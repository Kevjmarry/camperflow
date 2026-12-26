import { SupabaseClient } from "@supabase/supabase-js";
import { getUserShared } from "@/lib/supabase/staffMe";

export async function getEffectiveUser(supabase: SupabaseClient) {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) return null;

  // Speed (Kevin 2026-12-25): the same getUser() answer the staff shell already asked for (browser only).
  const { data: { user }, error } = await getUserShared();
  if (user) return user;

  // getUser() failed (network unreachable) — session.user is the offline fallback
  return error ? session.user : null;
}
