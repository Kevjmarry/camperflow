'use client'

import type { User } from '@supabase/supabase-js'
import { createClient } from '@/lib/supabase/client'

// Speed (Kevin 2026-12-25): the staff shell (theme, menus, page helper) and the booking page each
// asked "who is signed in" and read their staff profile on their own (5 times per page). They now
// share one answer for 15 seconds. Only a signed-in answer is kept (a failed or empty one is asked
// again); the profile is kept per user id, and any sign-in / sign-out / user change starts afresh.

export type StaffMeRow = { profile_id: string | null; company_id: string | null; role: string | null; can_manage: boolean | null; can_mechanical?: boolean | null; can_setup?: boolean | null }
type UserResult = { data: { user: User | null }; error: unknown }
type ProfileResult = { data: StaffMeRow | null; error: unknown }

const KEEP_MS = 15_000
let userShared: { at: number; answer: Promise<UserResult> } | null = null
let profileShared: { at: number; userId: string; answer: Promise<ProfileResult> } | null = null
let listening = false

/** Forget the shared answers (the signed-in user changed). */
export function resetStaffMe() {
  userShared = null
  profileShared = null
}

function listen() {
  if (listening || typeof window === 'undefined') return
  listening = true
  createClient().auth.onAuthStateChange((event, session) => {
    if (event === 'TOKEN_REFRESHED' || event === 'INITIAL_SESSION') return
    if (event === 'SIGNED_IN' && profileShared && session?.user?.id === profileShared.userId) return // same user, tab visible again
    resetStaffMe()
  })
}

/** supabase.auth.getUser(), shared: same result shape. */
export function getUserShared(): Promise<UserResult> {
  listen()
  if (userShared && Date.now() - userShared.at < KEEP_MS) return userShared.answer
  const answer = createClient().auth.getUser() as unknown as Promise<UserResult>
  const entry = { at: Date.now(), answer }
  userShared = entry
  answer.then((r) => { if ((!r.data?.user || r.error) && userShared === entry) userShared = null },
    () => { if (userShared === entry) userShared = null })
  return answer
}

/** This user's staff profile (profile_id, company_id, role, can_manage, can_mechanical, can_setup), shared; maybeSingle() result shape. */
export function getStaffProfileShared(userId: string): Promise<ProfileResult> {
  listen()
  if (profileShared && profileShared.userId === userId && Date.now() - profileShared.at < KEEP_MS) return profileShared.answer
  // Awaited once inside: a query builder runs again on every .then().
  const answer = (async () => (await createClient().from('staff_profiles').select('profile_id, company_id, role, can_manage, can_mechanical, can_setup')
    .eq('auth_user_id', userId).maybeSingle()) as unknown as ProfileResult)()
  const entry = { at: Date.now(), userId, answer }
  profileShared = entry
  answer.then((r) => { if (r.error && profileShared === entry) profileShared = null },
    () => { if (profileShared === entry) profileShared = null })
  return answer
}
