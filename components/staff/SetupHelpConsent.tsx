'use client'

import { useEffect, useMemo } from 'react'
import { createClient } from '@/lib/supabase/client'

// Support access (232): the sign-up form's "Let CamperFlow set up my account" tick is kept in the
// new user's sign-up details (user_metadata.setup_help). At the first sign-in the company's own
// admin turns access on for 7 days (set_support_access checks the role), then the mark is cleared.
// Shows nothing. Once per page load.

let ran = false

export default function SetupHelpConsent() {
  const supabase = useMemo(() => createClient(), [])
  useEffect(() => {
    if (ran) return
    ran = true
    void (async () => {
      const { data: { user } } = await supabase.auth.getUser()
      if (user?.user_metadata?.setup_help !== true) return
      const { error } = await supabase.rpc('set_support_access', { p_days: 7 })
      // Done, or this login isn't an admin who can grant it: either way, don't ask again.
      if (!error || error.message.includes('forbidden')) {
        await supabase.auth.updateUser({ data: { setup_help: null } })
      }
    })()
  }, [supabase])
  return null
}
