/**
 * Error alerts (Sentry), shared by the browser, server and edge set-ups.
 * Off unless NEXT_PUBLIC_SENTRY_DSN is set (Vercel Production only), so previews and CI send nothing.
 * No personal data: no IP addresses, cookies, headers, request bodies or user details, and every
 * query string is cut from URLs (guest links carry secret tokens). Errors only: no performance
 * tracing, no session replay, no source-map upload.
 */

import type { ErrorEvent, Breadcrumb } from '@sentry/nextjs'

export const SENTRY_DSN = (process.env.NEXT_PUBLIC_SENTRY_DSN || '').trim()

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const EMAIL_RE = /[^\s@"'<>]+@[^\s@"'<>]+\.[a-z]{2,}/gi

/** Cuts the query string and hash, and hides ids (booking tokens can be in the path). */
export function cleanUrl(url: string | undefined): string | undefined {
  if (!url) return url
  return url.split(/[?#]/)[0].replace(UUID_RE, ':id')
}

function cleanText(text: string | undefined): string | undefined {
  return text?.replace(EMAIL_RE, '[email]')
}

export function scrubEvent(event: ErrorEvent): ErrorEvent | null {
  delete event.user
  delete event.server_name
  if (event.request) {
    event.request = { url: cleanUrl(event.request.url), method: event.request.method }
  }
  if (event.message) event.message = cleanText(event.message)
  for (const ex of event.exception?.values ?? []) ex.value = cleanText(ex.value)
  if (event.breadcrumbs) event.breadcrumbs = event.breadcrumbs.map((b) => scrubBreadcrumb(b)).filter((b): b is Breadcrumb => !!b)
  if (event.tags?.url && typeof event.tags.url === 'string') event.tags.url = cleanUrl(event.tags.url)
  return event
}

export function scrubBreadcrumb(b: Breadcrumb): Breadcrumb | null {
  // Console lines can hold anything a page logged: keep the level, drop the text.
  if (b.category === 'console') return { ...b, message: undefined, data: undefined }
  const data = b.data ? { ...b.data } : undefined
  if (data) {
    for (const k of ['url', 'from', 'to']) if (typeof data[k] === 'string') data[k] = cleanUrl(data[k] as string)
    delete data.body
  }
  return { ...b, message: cleanText(b.message), data }
}

export const sentryOptions = {
  dsn: SENTRY_DSN,
  enabled: SENTRY_DSN !== '',
  environment: process.env.VERCEL_ENV || process.env.NEXT_PUBLIC_VERCEL_ENV || 'production',
  sendDefaultPii: false,
  tracesSampleRate: 0,
  maxBreadcrumbs: 30,
  beforeSend: scrubEvent,
  beforeBreadcrumb: scrubBreadcrumb,
}
