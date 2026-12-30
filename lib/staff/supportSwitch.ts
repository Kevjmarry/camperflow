'use client'

import type { SupabaseClient } from '@supabase/supabase-js'
import { clearOfflinePages } from '@/lib/offline/pagesCache'
import { ensureOutboxLoaded, getOutboxState } from '@/lib/offline/outbox'

// Support access (migration 232): CamperFlow support opens a customer company (support_open) or
// goes back home (support_leave). The login moves to another company, so nothing saved on this
// device for the old company may stay: saved pages, offline checklists, the staff outbox and the
// cached company theme are wiped, then the page reloads fully.

export type SupportStatus = { is_agent: boolean; display_name?: string; in_company_id?: string | null; in_company_name?: string | null }

/** Changes not yet sent to the server would be lost by a switch. */
export async function unsyncedChanges(): Promise<number> {
  try { await ensureOutboxLoaded() } catch { return 0 }
  return getOutboxState().entries.length
}

export async function wipeCompanyDataOnDevice(): Promise<void> {
  await clearOfflinePages()
  for (const name of ['camperflow-offline', 'camperflow-outbox']) {
    try { indexedDB.deleteDatabase(name) } catch { /* not there */ }
  }
  try {
    for (const k of Object.keys(localStorage)) {
      if ((k.startsWith('cf-') && k !== 'cf-text-size') || k.startsWith('camperflow:')) localStorage.removeItem(k)
    }
  } catch { /* storage blocked */ }
  try { sessionStorage.clear() } catch { /* storage blocked */ }
}

export async function supportSwitch(
  supabase: SupabaseClient<any>, to: { open: string } | { leave: true },
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (await unsyncedChanges() > 0) return { ok: false, error: 'unsynced' }
  const { error } = 'open' in to
    ? await supabase.rpc('support_open', { p_company_id: to.open })
    : await supabase.rpc('support_leave')
  if (error) return { ok: false, error: error.message.includes('no_support_access') ? 'no_access' : 'failed' }
  await wipeCompanyDataOnDevice()
  return { ok: true }
}
