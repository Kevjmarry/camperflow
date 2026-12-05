'use client'

import { useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import type { GuestSlotDay } from '@/lib/guest/slots'

// Guest portal PR 4 (migration 122): one day's slots (pickup or return). Choosing a slot moves the
// booking's time through guest_choose_slot(), which checks the deadline and free places again.
// No other times can be requested: guests call the company.

export default function SlotPicker({ code, token, kind, day, phone, locale }: {
  code: string; token: string; kind: 'pickup' | 'return'; day: GuestSlotDay; phone: string | null; locale: string
}) {
  const t = useTranslations('guestPortal.slots')
  const router = useRouter()
  const supabase = useMemo(() => createClient(), [])
  const [busy, setBusy] = useState<string | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  const choose = async (time: string) => {
    setBusy(time); setMsg(null)
    const { data, error } = await supabase.rpc('guest_choose_slot', { p_code: code, p_token: token, p_kind: kind, p_time: time })
    setBusy(null)
    const r = data as { ok?: boolean; error?: string } | null
    if (error || !r?.ok) {
      const key = r?.error && ['locked', 'full', 'no_slot', 'conflict', 'invalid_input'].includes(r.error) ? r.error : 'generic'
      setMsg({ ok: false, text: t(`errors.${key}`) })
      router.refresh()
      return
    }
    setMsg({ ok: true, text: t('saved', { time }) })
    router.refresh()
  }

  const dateLabel = new Date(`${day.date}T12:00:00Z`).toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' })
  const callUs = phone ? (
    <a href={`tel:${phone.replace(/\s+/g, '')}`} data-testid="slots-call" className="btn btn-secondary">{t('call', { phone })}</a>
  ) : null

  return (
    <section className="surface" data-testid={`slots-${kind}`} data-locked={day.locked ? 'true' : 'false'}
      style={{ padding: 'var(--space-5)', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
      <div>
        <h2 style={{ fontSize: 18, margin: 0 }}>{kind === 'pickup' ? t('pickupTitle') : t('returnTitle')}</h2>
        <p style={{ margin: 'var(--space-1) 0 0', color: 'rgb(var(--muted))' }}>
          {dateLabel} · <span data-testid={`slots-${kind}-current`}>{day.time}</span>
          {day.chosen_at && <span style={{ marginLeft: 6 }}>({t('chosen')})</span>}
        </p>
      </div>

      {day.locked ? (
        <>
          <p data-testid={`slots-${kind}-locked`} style={{ margin: 0 }}>{t('locked')}</p>
          {callUs}
        </>
      ) : day.slots.length === 0 ? (
        <>
          <p data-testid={`slots-${kind}-none`} style={{ margin: 0 }}>{t('noSlots')}</p>
          {callUs}
        </>
      ) : (
        <>
          <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
            {day.slots.map((s) => {
              const current = s.time === day.time
              const unavailable = !current && (s.free <= 0 || s.too_late)
              return (
                <button key={s.time} type="button" data-testid="slot" data-time={s.time} data-free={s.free} aria-pressed={current}
                  className={current ? 'btn btn-primary' : 'btn btn-secondary'} disabled={!!busy || current || unavailable}
                  onClick={() => choose(s.time)} style={{ minWidth: 96, flexDirection: 'column', display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                  <span style={{ fontWeight: 600 }}>{s.time}</span>
                  <span style={{ fontSize: 11 }}>{current ? t('yours') : s.free <= 0 ? t('full') : s.too_late ? t('tooLate') : t('free', { count: s.free })}</span>
                </button>
              )
            })}
          </div>
          <p style={{ margin: 0, fontSize: 13, color: 'rgb(var(--muted))' }}>{t('otherTime')}</p>
          {callUs}
        </>
      )}
      {msg && <span role="status" data-testid={`slots-${kind}-msg`} data-ok={msg.ok ? 'true' : 'false'}
        style={{ fontSize: 14, color: msg.ok ? 'rgb(var(--success))' : 'rgb(var(--danger))' }}>{msg.text}</span>}
    </section>
  )
}
