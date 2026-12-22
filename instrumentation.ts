// Error alerts (Sentry) on the server and edge. Off unless NEXT_PUBLIC_SENTRY_DSN is set; see lib/sentry/options.ts.
import * as Sentry from '@sentry/nextjs'
import { sentryOptions } from '@/lib/sentry/options'

export async function register() {
  if (!sentryOptions.enabled) return
  if (process.env.NEXT_RUNTIME === 'nodejs' || process.env.NEXT_RUNTIME === 'edge') {
    Sentry.init(sentryOptions)
  }
}

export const onRequestError: typeof Sentry.captureRequestError = (...args) => {
  if (!sentryOptions.enabled) return
  return Sentry.captureRequestError(...args)
}
