'use client'

import { useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase/client'

// Whether the signed-in staff member is a manager (admin role or can_manage). Used only to decide
// which menu links to show; the pages and the database enforce the real permissions.
// null while loading: manager-only links stay hidden until it is known.
// Speed (Kevin 2026-12-24): the menus and the search ask at the same moment (4 times per page);
// they now share one answer for 15 seconds.
let shared: { at: number; answer: Promise<boolean> } | null = null
function askCanManage(): Promise<boolean> {
  if (shared && Date.now() - shared.at < 15_000) return shared.answer
  const supabase = createClient()
  const answer = (async () => {
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return false
    const { data } = await supabase.from('staff_profiles').select('role, can_manage').eq('auth_user_id', user.id).maybeSingle()
    return !!data && (data.role === 'admin' || data.can_manage === true)
  })()
  answer.catch(() => { shared = null })
  shared = { at: Date.now(), answer }
  return answer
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
