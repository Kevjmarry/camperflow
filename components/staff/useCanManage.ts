'use client'

import { useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase/client'

// Whether the signed-in staff member is a manager (admin role or can_manage). Used only to decide
// which menu links to show; the pages and the database enforce the real permissions.
// null while loading: manager-only links stay hidden until it is known.
export function useCanManage(): boolean | null {
  const [canManage, setCanManage] = useState<boolean | null>(null)
  useEffect(() => {
    let alive = true
    const supabase = createClient()
    ;(async () => {
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) { if (alive) setCanManage(false); return }
      const { data } = await supabase.from('staff_profiles').select('role, can_manage').eq('auth_user_id', user.id).maybeSingle()
      if (alive) setCanManage(!!data && (data.role === 'admin' || data.can_manage === true))
    })()
    return () => { alive = false }
  }, [])
  return canManage
}
