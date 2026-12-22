'use client'

import { useEffect, useState } from 'react'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import type { Locale } from '@/i18n'
import { fillTranslations } from '@/lib/i18n/autoTranslate'
import type { GalleryPhoto } from '@/lib/booking/requestOptions'
import { shrink } from './ExtraPhotoEditor'

// Migration 212: up to 8 more photos per extra or package ("See photos" in the booking widget).
// The cover photo stays in ExtraPhotoEditor. Same public extra-photos bucket and company folder;
// every change saves at once. Captions are typed in the staff member's language and translated
// into the others automatically.

export const GALLERY_MAX = 8
const CAPTION_MAX = 120

export default function PhotoGalleryEditor({ companyId, ownerId, table, isAdmin, uiLang }: {
  companyId: string; ownerId: string; table: 'extras' | 'booking_charges'; isAdmin: boolean; uiLang: Locale
}) {
  const t = useTranslations('staffPricing.catalog.gallery')
  const supabase = createClient()
  const [gallery, setGallery] = useState<GalleryPhoto[] | null>(null)
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const url = (path: string) => supabase.storage.from('extra-photos').getPublicUrl(path).data.publicUrl

  useEffect(() => {
    let alive = true
    void supabase.from(table).select('gallery').eq('company_id', companyId).eq('id', ownerId).maybeSingle()
      .then(({ data }) => { if (alive) setGallery(Array.isArray(data?.gallery) ? (data.gallery as GalleryPhoto[]) : []) })
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load once per item
  }, [companyId, ownerId, table])

  const save = async (next: GalleryPhoto[], okText: string): Promise<boolean> => {
    const { error } = await supabase.from(table).update({ gallery: next }).eq('company_id', companyId).eq('id', ownerId)
    if (error) { setMsg({ ok: false, text: t('failed') }); return false }
    setGallery(next); setMsg({ ok: true, text: okText })
    return true
  }

  const add = async (files: FileList | null) => {
    if (!files || !gallery) return
    const room = GALLERY_MAX - gallery.length
    if (room <= 0) { setMsg({ ok: false, text: t('full') }); return }
    setBusy(true); setMsg(null)
    const added: GalleryPhoto[] = []
    const safeId = ownerId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 60)
    for (const [i, file] of Array.from(files).slice(0, room).entries()) {
      const blob = await shrink(file)
      if (!blob || blob.size > 2 * 1024 * 1024) { setMsg({ ok: false, text: t('invalid') }); continue }
      const path = `${companyId}/${safeId}-g${Date.now()}-${i}.jpg`
      const up = await supabase.storage.from('extra-photos').upload(path, blob, { contentType: 'image/jpeg', upsert: false })
      if (up.error) { setMsg({ ok: false, text: t('failed') }); continue }
      added.push({ path, caption_i18n: null })
    }
    if (added.length) {
      const ok = await save([...gallery, ...added], files.length > room ? t('full') : t('saved'))
      if (!ok) await supabase.storage.from('extra-photos').remove(added.map((a) => a.path))
    }
    setBusy(false)
  }

  const remove = async (i: number) => {
    if (!gallery) return
    setBusy(true); setMsg(null)
    const gone = gallery[i]
    if (await save(gallery.filter((_, k) => k !== i), t('removed'))) await supabase.storage.from('extra-photos').remove([gone.path])
    setBusy(false)
  }

  const move = async (i: number, dir: -1 | 1) => {
    if (!gallery) return
    const j = i + dir
    if (j < 0 || j >= gallery.length) return
    const next = [...gallery]; [next[i], next[j]] = [next[j], next[i]]
    setBusy(true); setMsg(null)
    await save(next, t('saved'))
    setBusy(false)
  }

  const saveCaption = async (i: number) => {
    if (!gallery) return
    const photo = gallery[i]
    const text = (drafts[photo.path] ?? '').trim().slice(0, CAPTION_MAX)
    if (text === (photo.caption_i18n?.[uiLang] ?? '').trim()) return
    setBusy(true); setMsg(null)
    let caption: GalleryPhoto['caption_i18n'] = null
    let failed = false
    if (text) {
      const tr = await fillTranslations([{ [uiLang]: text }], uiLang, true)
      failed = !!tr.error
      caption = Object.fromEntries(Object.entries(tr.error ? { [uiLang]: text } : tr.fields[0])
        .map(([l, v]) => [l, String(v ?? '').slice(0, CAPTION_MAX)]))
    }
    const next = gallery.map((p, k) => (k === i ? { ...p, caption_i18n: caption } : p))
    await save(next, !text ? t('saved') : failed ? t('translateFailed') : t('savedTranslated'))
    setBusy(false)
  }

  if (!gallery) return null
  return (
    <div data-testid={`gallery-editor-${ownerId}`} data-count={gallery.length} style={{ display: 'grid', gap: 'var(--space-2)' }}>
      <div>
        <p className="label" style={{ margin: 0 }}>{t('title')}</p>
        <p className="helper-text" style={{ margin: 0 }}>{t('helper', { max: GALLERY_MAX })}</p>
      </div>
      {gallery.map((p, i) => (
        <div key={p.path} data-testid="gallery-photo" style={{ display: 'flex', gap: 'var(--space-2)', alignItems: 'center', flexWrap: 'wrap' }}>
          {/* eslint-disable-next-line @next/next/no-img-element -- company photo from storage */}
          <img src={url(p.path)} alt="" style={{ width: 56, height: 56, objectFit: 'cover', borderRadius: 6 }} />
          <input className="input" style={{ flex: '1 1 160px', minWidth: 0 }} maxLength={CAPTION_MAX} disabled={!isAdmin || busy}
            data-testid="gallery-caption" placeholder={t('captionPlaceholder')} aria-label={t('captionPlaceholder')}
            value={drafts[p.path] ?? p.caption_i18n?.[uiLang] ?? ''}
            onChange={(e) => setDrafts((d) => ({ ...d, [p.path]: e.target.value }))}
            onBlur={() => void saveCaption(i)} />
          {isAdmin && (
            <span style={{ display: 'flex', gap: 4 }}>
              <button type="button" className="btn btn-secondary" disabled={busy || i === 0} aria-label={t('up')} title={t('up')}
                data-testid="gallery-up" onClick={() => void move(i, -1)}>↑</button>
              <button type="button" className="btn btn-secondary" disabled={busy || i === gallery.length - 1} aria-label={t('down')} title={t('down')}
                data-testid="gallery-down" onClick={() => void move(i, 1)}>↓</button>
              <button type="button" className="btn btn-secondary" disabled={busy} data-testid="gallery-remove"
                onClick={() => void remove(i)}>{t('remove')}</button>
            </span>
          )}
        </div>
      ))}
      {isAdmin && (
        <div style={{ display: 'flex', gap: 'var(--space-2)', alignItems: 'center', flexWrap: 'wrap' }}>
          {gallery.length < GALLERY_MAX && (
            <label className="btn btn-secondary" style={{ cursor: busy ? 'wait' : 'pointer' }}>
              {t('add')}
              <input type="file" multiple accept="image/jpeg,image/png,image/webp" data-testid="gallery-file" disabled={busy}
                style={{ display: 'none' }} onChange={(e) => { void add(e.target.files); e.target.value = '' }} />
            </label>
          )}
          <span style={{ fontSize: 13, color: 'rgb(var(--muted))' }}>{t('count', { n: gallery.length, max: GALLERY_MAX })}</span>
        </div>
      )}
      {msg && <span data-testid="gallery-msg" role="status" style={{ fontSize: 13, color: msg.ok ? 'rgb(var(--success))' : 'rgb(var(--danger))' }}>{msg.text}</span>}
    </div>
  )
}
