'use client'

// Speed (Kevin 2026-12-24): the menu badges were re-counted on every page change, twice (top menu
// and phone menu). Both menus now share one count per company, asked again at most every 30 s on
// page change, or at once when something changed (force).

type Entry = { value: number; at: number; pending: Promise<number> | null }
const entries = new Map<string, Entry>()
const MAX_AGE_MS = 30_000

export function sharedCount(key: string, load: () => PromiseLike<number>, force = false): Promise<number> {
  const e = entries.get(key)
  if (e?.pending) return e.pending
  if (e && !force && Date.now() - e.at < MAX_AGE_MS) return Promise.resolve(e.value)
  const pending = Promise.resolve(load()).then(
    (value) => { entries.set(key, { value, at: Date.now(), pending: null }); return value },
    () => { entries.delete(key); return e?.value ?? 0 },
  )
  entries.set(key, { value: e?.value ?? 0, at: e?.at ?? 0, pending })
  return pending
}
