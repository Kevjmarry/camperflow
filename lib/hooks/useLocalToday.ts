'use client'

import { useSyncExternalStore } from 'react'

const localDate = () => new Date().toLocaleDateString('en-CA')
const noSubscribe = () => () => {}
const notYetKnown = () => ''

/**
 * The visitor's local date (YYYY-MM-DD). The page is first rendered on the server (UTC), and the
 * browser keeps attributes rendered there when it takes over, so a visitor east of UTC late in the
 * day got yesterday as the earliest date. Here the server render and hydration both give '' (no
 * date yet, so no limit), and the browser's own date follows right after.
 */
export function useLocalToday(): string {
  return useSyncExternalStore(noSubscribe, localDate, notYetKnown)
}
