'use client'

// Last-resort error page (the root layout itself failed). Reports the error to Sentry when it is on.
import * as Sentry from '@sentry/nextjs'
import { useEffect } from 'react'

export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => { Sentry.captureException(error) }, [error])
  return (
    <html lang="en">
      <body style={{ fontFamily: 'system-ui, sans-serif', padding: 24 }}>
        <h1 style={{ fontSize: 20 }}>Something went wrong</h1>
        <p>Please try again. If it keeps happening, contact your rental company.</p>
        <button type="button" onClick={() => reset()} data-testid="global-error-retry">Try again</button>
      </body>
    </html>
  )
}
