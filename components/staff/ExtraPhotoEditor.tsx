'use client'

import { useState } from 'react'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { hint } from '@/lib/ui/hint'

// Extras phase 6 (migration 119): one photo per catalogue extra, shown to guests in the widget.
// Stored in the public extra-photos bucket under {company}/; managers upload (storage rules check
// the company). Photos are scaled to at most 1200 px and saved as JPEG in the browser first.
// Migration 208: packages use it too (table 'booking_charges', same bucket and folder).

const MAX_SIDE = 1200

export async function shrink(file: File): Promise<Blob | null> {
  try {
    const url = URL.createObjectURL(file)
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image(); el.onload = () => resolve(el); el.onerror = reject; el.src = url
    })
    URL.revokeObjectURL(url)
    const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    return await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85))
  } catch {
    return null
  }
}

export default function ExtraPhotoEditor({ companyId, extraId, photoPath, isAdmin, onChanged, table = 'extras' }: {
  companyId: string; extraId: string; photoPath: string | null; isAdmin: boolean; onChanged: (path: string | null) => void
  /** Where the photo path is saved: a catalogue extra, or a package (booking_charges, migration 208). */
  table?: 'extras' | 'booking_charges'
}) {
  const t = useTranslations('staffPricing.catalog.photo')
  const tHint = useTranslations('hints')
  const supabase = createClient()
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const url = photoPath ? supabase.storage.from('extra-photos').getPublicUrl(photoPath).data.publicUrl : null

  const upload = async (file: File | undefined) => {
    if (!file) return
    setBusy(true); setMsg(null)
    const blob = await shrink(file)
    if (!blob || blob.size > 2 * 1024 * 1024) { setBusy(false); setMsg({ ok: false, text: t('invalid') }); return }
    const path = `${companyId}/${extraId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 60)}-${Date.now()}.jpg`
    const up = await supabase.storage.from('extra-photos').upload(path, blob, { contentType: 'image/jpeg', upsert: false })
    if (up.error) { setBusy(false); setMsg({ ok: false, text: t('failed') }); return }
    const { error } = await supabase.from(table).update({ photo_path: path }).eq('company_id', companyId).eq('id', extraId)
    if (error) { setBusy(false); setMsg({ ok: false, text: t('failed') }); return }
    if (photoPath) await supabase.storage.from('extra-photos').remove([photoPath])
    setBusy(false); setMsg({ ok: true, text: t('saved') })
    onChanged(path)
  }

  const remove = async () => {
    if (!photoPath) return
    setBusy(true); setMsg(null)
    const { error } = await supabase.from(table).update({ photo_path: null }).eq('company_id', companyId).eq('id', extraId)
    if (!error) await supabase.storage.from('extra-photos').remove([photoPath])
    setBusy(false)
    if (error) { setMsg({ ok: false, text: t('failed') }); return }
    setMsg({ ok: true, text: t('removed') })
    onChanged(null)
  }

  return (
    <div data-testid="catalog-photo" data-has-photo={photoPath ? 'true' : 'false'} style={{ display: 'flex', gap: 'var(--space-3)', alignItems: 'center', flexWrap: 'wrap' }}>
      {url
        // eslint-disable-next-line @next/next/no-img-element -- company photo from storage
        ? <img src={url} alt="" data-testid="catalog-photo-img" style={{ width: 72, height: 72, objectFit: 'cover', borderRadius: 6 }} />
        : <span style={{ fontSize: 13, color: 'rgb(var(--muted))' }}>{t('none')}</span>}
      {isAdmin && (
        <>
          <label className="btn btn-secondary" style={{ cursor: busy ? 'wait' : 'pointer' }}>
            {photoPath ? t('replace') : t('add')}
            <input type="file" accept="image/jpeg,image/png,image/webp" data-testid="catalog-photo-file" disabled={busy}
              style={{ display: 'none' }} onChange={(e) => { void upload(e.target.files?.[0]); e.target.value = '' }} />
          </label>
          {photoPath && <button type="button" className="btn btn-secondary" data-testid="catalog-photo-remove" {...hint(tHint('extraPhotoRemove'))} disabled={busy} onClick={remove}>{t('remove')}</button>}
        </>
      )}
      {msg && <span data-testid="catalog-photo-msg" role="status" style={{ fontSize: 13, color: msg.ok ? 'rgb(var(--success))' : 'rgb(var(--danger))' }}>{msg.text}</span>}
    </div>
  )
}
