// Error alerts (Sentry) in the browser. Off unless NEXT_PUBLIC_SENTRY_DSN is set; see lib/sentry/options.ts.
// Loaded only when on, so pages without a DSN (previews, CI) carry no Sentry code.
import { sentryOptions } from '@/lib/sentry/options'

if (sentryOptions.enabled) {
  void import('@sentry/nextjs').then((Sentry) => Sentry.init(sentryOptions)).catch(() => {})
}
