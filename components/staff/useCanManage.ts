'use client'

import { useEffect, useState } from 'react'
import { getStaffProfileShared, getUserShared } from '@/lib/supabase/staffMe'

// Whether the signed-in staff member is a manager (admin role or can_manage). Used only to decide
// which menu links to show; the pages and the database enforce the real permissions.
// null while loading: manager-only links stay hidden until it is known.
// Speed (Kevin 2026-12-24): the menus and the search ask at the same moment (4 times per page);
// they now share one answer for 15 seconds.
let shared: { at: number; answer: Promise<boolean> } | null = null
function askCanManage(): Promise<boolean> {
  if (shared && Date.now() - shared.at < 15_000) return shared.answer
  // Speed (Kevin 2026-12-25): the user and profile come from the shell's shared answer (lib/supabase/staffMe).
  const answer = (async () => {
    const { data: { user } } = await getUserShared()
    if (!user) return false
    const { data } = await getStaffProfileShared(user.id)
    return !!data && (data.role === 'admin' || data.can_manage === true)
  })()
  answer.catch(() => { shared = null })
  shared = { at: Date.now(), answer }
  return answer
}

// Menus per type (Cowork staff plan, Kevin 2027-01-01): managers keep the full menus; other staff
// get their own bar, with Problems for mechanics. null while loading.
export type StaffKind = { manager: boolean; mechanic: boolean }
let kindShared: { at: number; answer: Promise<StaffKind> } | null = null
function askKind(): Promise<StaffKind> {
  if (kindShared && Date.now() - kindShared.at < 15_000) return kindShared.answer
  const answer = (async () => {
    const { data: { user } } = await getUserShared()
    if (!user) return { manager: false, mechanic: false }
    const { data } = await getStaffProfileShared(user.id)
    return { manager: !!data && (data.role === 'admin' || data.can_manage === true), mechanic: data?.can_mechanical === true }
  })()
  answer.catch(() => { kindShared = null })
  kindShared = { at: Date.now(), answer }
  return answer
}

export function useStaffKind(): StaffKind | null {
  const [kind, setKind] = useState<StaffKind | null>(null)
  useEffect(() => {
    let alive = true
    askKind().then((v) => { if (alive) setKind(v) }, () => { if (alive) setKind({ manager: false, mechanic: false }) })
    return () => { alive = false }
  }, [])
  return kind
}

export function useCanManage(): boolean | null {
  const [canManage, setCanManage] = useState<boolean | null>(null)
  useEffect(() => {
    let alive = true
    askCanManage().then((v) => { if (alive) setCanManage(v) }, () => { if (alive) setCanManage(false) })
    return () => { alive = false }
  }, [])
  return canManage
}
