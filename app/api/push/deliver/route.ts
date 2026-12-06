import { NextRequest, NextResponse } from 'next/server'
import { createClient as createSupabaseClient } from '@supabase/supabase-js'
import { buildGuestMessage, buildMessage, pushConfigured, sendToDevice } from '@/lib/notifications/sendPush'
import type { ClaimedGuestPush, ClaimedPush } from '@/lib/notifications/types'

// Push notifications PR 1: sends the queued pushes. Called every 15 minutes by the database
// job (migration 102, pg_cron + pg_net) with "Authorization: Bearer <PUSH_DELIVER_SECRET>".
// No service-role key: it runs as anon, and claim_push_batch / report_push_results only
// answer with the same secret (kept in Supabase Vault).
// PR 4: guest pushes go the same way (claim_guest_push_batch / report_guest_push_results).

export const runtime = 'nodejs'
export const maxDuration = 60

const BATCHES = 5

export async function POST(request: NextRequest) {
  const secret = process.env.PUSH_DELIVER_SECRET?.trim()
  const header = (request.headers.get('authorization') ?? '').trim()
  if (!secret || secret.length < 32 || header !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  if (!pushConfigured()) return NextResponse.json({ error: 'VAPID keys missing' }, { status: 500 })

  const supabase = createSupabaseClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  })

  let sentTotal = 0
  for (let batch = 0; batch < BATCHES; batch++) {
    const { data, error } = await supabase.rpc('claim_push_batch', { p_secret: secret, p_limit: 100 })
    if (error) {
      console.error('[push] claim failed', error)
      return NextResponse.json({ error: 'claim failed' }, { status: 500 })
    }
    const items = (data ?? []) as ClaimedPush[]
    if (items.length === 0) break

    const sent: string[] = []
    const failed: { id: string; error: string }[] = []
    const gone: string[] = []

    await Promise.all(items.map(async (item) => {
      let ok = false
      const errors: string[] = []
      for (const device of item.devices) {
        const msg = await buildMessage(item.type, item.payload, device.locale, `${item.type}:${String(item.payload.booking_id ?? item.payload.request_id ?? item.id)}`)
        const res = await sendToDevice(device, msg)
        if (res.result === 'sent') ok = true
        else if (res.result === 'gone') gone.push(device.id)
        else errors.push(res.error ?? 'failed')
      }
      if (ok) sent.push(item.id)
      else failed.push({ id: item.id, error: errors[0] ?? 'no_device' })
    }))

    const { error: reportError } = await supabase.rpc('report_push_results', { p_secret: secret, p_results: { sent, failed, gone } })
    if (reportError) {
      console.error('[push] report failed', reportError)
      return NextResponse.json({ error: 'report failed' }, { status: 500 })
    }
    sentTotal += sent.length
    if (items.length < 100) break
  }

  let guestTotal = 0
  for (let batch = 0; batch < BATCHES; batch++) {
    const { data, error } = await supabase.rpc('claim_guest_push_batch', { p_secret: secret, p_limit: 100 })
    if (error) {
      console.error('[push] guest claim failed', error)
      return NextResponse.json({ error: 'guest claim failed' }, { status: 500 })
    }
    const items = (data ?? []) as ClaimedGuestPush[]
    if (items.length === 0) break

    const sent: string[] = []
    const failed: { id: string; error: string }[] = []
    const gone: string[] = []

    await Promise.all(items.map(async (item) => {
      let ok = false
      const errors: string[] = []
      for (const device of item.devices) {
        const msg = await buildGuestMessage(item.type, item.payload, device.locale,
          { code: item.code, token: item.token, companyName: item.company_name }, `${item.type}:${item.id}`)
        const res = await sendToDevice(device, msg)
        if (res.result === 'sent') ok = true
        else if (res.result === 'gone') gone.push(device.id)
        else errors.push(res.error ?? 'failed')
      }
      if (ok) sent.push(item.id)
      else failed.push({ id: item.id, error: errors[0] ?? 'no_device' })
    }))

    const { error: reportError } = await supabase.rpc('report_guest_push_results', { p_secret: secret, p_results: { sent, failed, gone } })
    if (reportError) {
      console.error('[push] guest report failed', reportError)
      return NextResponse.json({ error: 'guest report failed' }, { status: 500 })
    }
    guestTotal += sent.length
    if (items.length < 100) break
  }

  return NextResponse.json({ ok: true, sent: sentTotal, guest: guestTotal })
}
