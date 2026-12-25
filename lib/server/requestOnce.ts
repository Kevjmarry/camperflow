import { AsyncLocalStorage } from 'node:async_hooks'

// Speed (Kevin 2026-12-25, Cowork re-check): React cache() shares answers within one server render,
// but does nothing in route handlers. /api/staff/ops-snapshot runs 8 loaders at once and each asked
// "who is signed in, which company, what's today, which time zone" again (~64 database calls a load).
// A route wraps its work in withRequestOnce(); inside it, requestOnce() runs each lookup once.
// Outside a wrapped route it simply runs the lookup (callers keep their own cache() for renders).

const store = new AsyncLocalStorage<Map<string, Promise<unknown>>>()

export function withRequestOnce<T>(fn: () => Promise<T>): Promise<T> {
  return store.run(new Map(), fn)
}

export function requestOnce<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const memo = store.getStore()
  if (!memo) return fn()
  let p = memo.get(key) as Promise<T> | undefined
  if (!p) { p = fn(); memo.set(key, p) }
  return p
}
