'use client'

import { useEffect, useMemo, useState } from 'react'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { buildCompanyExport, type ExportProgress } from '@/lib/accounts/exportData'
import { hint } from '@/lib/ui/hint'

// "Export my data" (Company → Advanced; account data lifecycle, Terms "Ending the service"):
// company admins only. The ZIP is built in this browser from the company's own records and
// files (see lib/accounts/exportData.ts); nothing goes through a CamperFlow server.

export default function DataExportSection({ companyId }: { companyId: string }) {
  const t = useTranslations('dataExport')
  const tHint = useTranslations('hints')
  const supabase = useMemo(() => createClient(), [])
  const [admin, setAdmin] = useState(false)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<ExportProgress | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => {
    let alive = true
    void (async () => {
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) return
      const { data } = await supabase.from('staff_profiles').select('role, is_support').eq('auth_user_id', user.id).eq('company_id', companyId).maybeSingle()
      // Support access (232): CamperFlow support can't export the company's data.
      if (alive) setAdmin(data?.role === 'admin' && data?.is_support !== true)
    })()
    return () => { alive = false }
  }, [supabase, companyId])

  if (!admin) return null

  async function run() {
    setBusy(true); setMsg(null); setProgress(null)
    try {
      const blob = await buildCompanyExport(supabase, companyId, setProgress)
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `camperflow-export-${new Date().toISOString().slice(0, 10)}.zip`
      document.body.appendChild(a); a.click(); a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 10_000)
      setMsg({ ok: true, text: t('done') })
    } catch {
      setMsg({ ok: false, text: t('failed') })
    } finally {
      setBusy(false); setProgress(null)
    }
  }

  return (
    <div id="data-export" data-testid="data-export">
      <h2 style={{ fontSize: '20px', marginBottom: 'var(--space-2)', color: 'rgb(var(--text))' }}>{t('title')}</h2>
      <p className="helper-text" style={{ marginBottom: 'var(--space-4)' }}>{t('helper')}</p>
      <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', flexWrap: 'wrap' }}>
        <button type="button" className="btn btn-secondary" data-testid="data-export-start" {...hint(tHint('dataExport'))} disabled={busy} onClick={() => void run()}>
          {busy ? t('working') : t('button')}
        </button>
        {progress && (
          <span role="status" data-testid="data-export-progress" style={{ fontSize: 14, color: 'rgb(var(--muted))' }}>
            {t(`progress.${progress.step}`, { done: progress.done, total: progress.total })}
          </span>
        )}
        {msg && <span role="status" data-testid="data-export-msg" style={{ fontSize: 14, color: msg.ok ? 'rgb(var(--success))' : 'rgb(var(--danger))' }}>{msg.text}</span>}
      </div>
    </div>
  )
}
