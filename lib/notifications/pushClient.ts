'use client'

import type { SupabaseClient } from '@supabase/supabase-js'

// Push notifications PR 1: turning push on/off for this browser or phone.
// iPhone/iPad: only works when CamperFlow is added to the Home Screen (iOS 16.4+).

export type PushSupport = 'supported' | 'unsupported' | 'ios-needs-home-screen' | 'not-configured'

export function pushSupport(): PushSupport {
  if (typeof window === 'undefined') return 'unsupported'
  if (!process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY) return 'not-configured'
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent)
  const standalone = window.matchMedia?.('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    return ios && !standalone ? 'ios-needs-home-screen' : 'unsupported'
  }
  return 'supported'
}

function keyToBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const pad = '='.repeat((4 - (base64url.length % 4)) % 4)
  const raw = atob((base64url + pad).replace(/-/g, '+').replace(/_/g, '/'))
  const out = new Uint8Array(new ArrayBuffer(raw.length))
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i)
  return out
}

/** The browser's current push subscription, if any. */
export async function currentSubscription(): Promise<PushSubscription | null> {
  if (pushSupport() !== 'supported') return null
  const reg = await navigator.serviceWorker.getRegistration()
  return (await reg?.pushManager.getSubscription()) ?? null
}

/** Asks permission, subscribes this device and stores it for the signed-in person. */
export async function enablePush(supabase: SupabaseClient, locale: string): Promise<'ok' | 'denied' | 'error'> {
  if (pushSupport() !== 'supported') return 'error'
  const permission = await Notification.requestPermission()
  if (permission !== 'granted') return 'denied'
  const reg = await navigator.serviceWorker.ready
  const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: keyToBytes(process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY!),
  }))
  const json = sub.toJSON()
  const { error } = await supabase.rpc('register_push_subscription', {
    p_endpoint: sub.endpoint,
    p_p256dh: json.keys?.p256dh ?? '',
    p_auth: json.keys?.auth ?? '',
    p_locale: locale,
    p_user_agent: navigator.userAgent,
  })
  return error ? 'error' : 'ok'
}

/** Unsubscribes this device and removes it from the person's devices. */
export async function disablePush(supabase: SupabaseClient, companyId: string): Promise<void> {
  const sub = await currentSubscription()
  if (!sub) return
  await supabase.from('push_subscriptions').delete().eq('company_id', companyId).eq('endpoint', sub.endpoint)
  await sub.unsubscribe()
}
