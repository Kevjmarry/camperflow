'use client'

// Page helper state (migration 186): this staff member's switch and seen tours, shared by the
// helper overlay (PageHelper) and the "?" buttons in the menus. Saved in staff_helper_state with
// the person's own session (RLS: own row, own company). No row = new person = helper on.

import { useSyncExternalStore } from 'react'
import { createClient } from '@/lib/supabase/client'
import { getStaffProfileShared, getUserShared } from '@/lib/supabase/staffMe'

export type HelperRun = { tour: string; step: number; manual: boolean }
export type HelperState = {
  loaded: boolean
  enabled: boolean
  /** Button hints (HintLayer), migration 235: on unless the person switched them off. */
  hints: boolean
  seen: string[]
  profileId: string | null
  companyId: string | null
  run: HelperRun | null
}

let state: HelperState = { loaded: false, enabled: false, hints: true, seen: [], profileId: null, companyId: null, run: null }
const listeners = new Set<() => void>()
const set = (patch: Partial<HelperState>) => { state = { ...state, ...patch }; listeners.forEach((l) => l()) }
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l) } }
const SERVER: HelperState = state

export function useHelper(): HelperState {
  return useSyncExternalStore(subscribe, () => state, () => SERVER)
}

let loading: Promise<void> | null = null
export function loadHelper(): Promise<void> {
  if (state.loaded) return Promise.resolve()
  loading ??= (async () => {
    const supabase = createClient()
    // Speed (Kevin 2026-12-25): the user and profile come from the shell's shared answer (lib/supabase/staffMe).
    const { data: { user } } = await getUserShared()
    if (!user) { loading = null; return }
    const { data: me } = await getStaffProfileShared(user.id)
    if (!me?.profile_id || !me.company_id) { loading = null; return }
    // select('*'): works before and after 235 (hints_enabled missing = on).
    const { data: row } = await supabase.from('staff_helper_state').select('*')
      .eq('profile_id', me.profile_id).eq('company_id', me.company_id).maybeSingle()
    set({
      loaded: true, profileId: me.profile_id as string, companyId: me.company_id as string,
      enabled: row ? row.enabled === true : true,
      hints: row ? (row as { hints_enabled?: boolean | null }).hints_enabled !== false : true,
      seen: row ? ((row.seen as string[] | null) ?? []) : [],
    })
  })()
  return loading
}

async function persist() {
  if (!state.profileId || !state.companyId) return
  const row = {
    profile_id: state.profileId, company_id: state.companyId, enabled: state.enabled,
    seen: state.seen.slice(-200), updated_at: new Date().toISOString(),
  }
  const { error } = await createClient().from('staff_helper_state').upsert({ ...row, hints_enabled: state.hints }, { onConflict: 'profile_id' })
  // Before migration 235 the column doesn't exist: keep saving the tours.
  if (error && /hints_enabled/.test(error.message)) await createClient().from('staff_helper_state').upsert(row, { onConflict: 'profile_id' })
}

export const helperActions = {
  start(tour: string, manual: boolean) { set({ run: { tour, step: 0, manual } }) },
  go(step: number) { if (state.run) set({ run: { ...state.run, step } }) },
  /** Close without counting the tour as seen (left the page, nothing to point at). */
  stop() { if (state.run) set({ run: null }) },
  /** Finished or skipped: the tour counts as seen and won't start by itself again. */
  async finish() {
    const tour = state.run?.tour
    set({ run: null, seen: tour && !state.seen.includes(tour) ? [...state.seen, tour] : state.seen })
    await persist()
  },
  async setHints(hints: boolean) {
    set({ hints })
    await persist()
  },
  async setEnabled(enabled: boolean) {
    set({ enabled, ...(enabled ? {} : { run: null }) })
    await persist()
  },
}
