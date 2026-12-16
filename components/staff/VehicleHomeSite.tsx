'use client'

import { useEffect, useMemo, useState } from 'react'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'

// Migration 194: the van's home site. Shown only when the company has 2 or more sites; the widget
// then offers the van only at that site (empty = every site). Saves on change; scoped to the company.

export default function VehicleHomeSite({ companyId, vehicleId }: { companyId: string; vehicleId: string }) {
  const t = useTranslations('locations')
  const supabase = useMemo(() => createClient(), [])
  const [sites, setSites] = useState<{ id: string; name: string }[]>([])
  const [home, setHome] = useState('')
  const [state, setState] = useState<'' | 'saving' | 'saved' | 'error'>('')

  useEffect(() => {
    let alive = true
    Promise.all([
      supabase.from('company_locations').select('id, name').eq('company_id', companyId).order('sort_order').order('name'),
      supabase.from('vehicles').select('home_location_id').eq('id', vehicleId).eq('company_id', companyId).maybeSingle(),
    ]).then(([{ data: s }, { data: v }]) => {
      if (!alive) return
      setSites((s ?? []) as { id: string; name: string }[])
      setHome((v as { home_location_id?: string | null } | null)?.home_location_id ?? '')
    })
    return () => { alive = false }
  }, [supabase, companyId, vehicleId])

  if (sites.length < 2) return null

  const change = async (id: string) => {
    setHome(id); setState('saving')
    const { data, error } = await supabase.from('vehicles').update({ home_location_id: id || null })
      .eq('id', vehicleId).eq('company_id', companyId).select('id')
    setState(error || !data?.length ? 'error' : 'saved')
  }

  return (
    <div data-testid="vehicle-home-site" style={{ display: 'flex', flexDirection: 'column', gap: 4, marginBottom: 'var(--space-4)' }}>
      <label htmlFor="vehicle-home-site" className="label">{t('homeSite')}</label>
      <select id="vehicle-home-site" className="input" data-testid="vehicle-home-site-select" value={home} style={{ maxWidth: 360 }}
        disabled={state === 'saving'} onChange={(e) => void change(e.target.value)}>
        <option value="">{t('allSites')}</option>
        {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
      </select>
      <p className="helper-text" style={{ margin: 0 }} data-testid="vehicle-home-site-state" data-state={state}>
        {state === 'saved' ? t('saved') : state === 'error' ? t('errors.save') : t('homeSiteHelp')}
      </p>
    </div>
  )
}
