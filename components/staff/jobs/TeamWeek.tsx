'use client'

import { useEffect, useMemo, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { appNowMs } from '@/lib/time/appNow'
import TeamWeekGrid from './TeamWeekGrid'
import type { Job, Problem } from './JobBoard'

// Who works when, on the Team page (Cowork staff plan, Kevin 2027-01-01): loads the same jobs,
// open problems and people as the Jobs board, then draws the week grid.
type Person = { profile_id: string; name: string | null; email: string | null; can_clean: boolean | null; can_mechanical: boolean | null; is_trainee: boolean }
const DAY = 86_400_000

export default function TeamWeek({ companyId, locale }: { companyId: string; locale: string }) {
  const supabase = useMemo(() => createClient(), [])
  const [data, setData] = useState<{ jobs: Job[]; problems: Problem[]; people: Person[] } | null>(null)

  useEffect(() => {
    let off = false
    const now = appNowMs()
    Promise.all([
      supabase.rpc('list_job_board', { p_from: new Date(now - 14 * DAY).toISOString(), p_to: new Date(now + 90 * DAY).toISOString() }),
      supabase.from('vehicle_issues').select('id, title, blocking, vehicle_id, assigned_profile_id, planned_at, vehicles(name, registration_plate)')
        .eq('company_id', companyId).eq('resolved', false).order('created_at', { ascending: false }).limit(200),
      supabase.from('staff_profiles').select('profile_id, name, email, can_clean, can_mechanical, is_trainee')
        .eq('company_id', companyId).eq('active', true).order('name'),
    ]).then(([board, issues, staff]) => {
      if (off) return
      const b = board.data as { jobs?: Job[]; error?: string } | null
      setData({
        jobs: b && !b.error && Array.isArray(b.jobs) ? b.jobs : [],
        problems: (issues.data ?? []) as unknown as Problem[],
        people: ((staff.data ?? []) as Person[]).filter((x) => x.can_clean || x.can_mechanical || x.is_trainee),
      })
    })
    return () => { off = true }
  }, [supabase, companyId])

  if (!data) return null
  return <TeamWeekGrid companyId={companyId} locale={locale} jobs={data.jobs} problems={data.problems} people={data.people} />
}
