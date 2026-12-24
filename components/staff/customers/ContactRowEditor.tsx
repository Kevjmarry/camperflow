'use client'

import { useState } from 'react'
import { useTranslations } from 'next-intl'
import type { SupabaseClient } from '@supabase/supabase-js'
import { saveContact } from '@/lib/customers/saveContact'
import { joinName, splitName } from '@/lib/customers/names'

// Edit a client's name, e-mail and phone right in the Contacts list (Kevin 2026-12-14). Same rights
// as the profile; upcoming bookings get the new details too (lib/customers/saveContact.ts).

export interface EditableContact { id: string; full_name: string | null; email: string | null; phone: string | null; first_name?: string | null; last_name?: string | null }

export default function ContactRowEditor({ supabase, companyId, contact, onSaved, onCancel }: {
  supabase: SupabaseClient
  companyId: string
  contact: EditableContact
  onSaved: (saved: { full_name: string; email: string | null; phone: string | null }) => void
  onCancel: () => void
}) {
  const t = useTranslations('staffCustomers.edit')
  // 216: first name + surname (the one-field name is split the same way as the database does).
  const [name, setName] = useState(contact.first_name ?? splitName(contact.full_name).first)
  const [lastName, setLastName] = useState(contact.last_name ?? splitName(contact.full_name).last)
  const [email, setEmail] = useState(contact.email ?? '')
  const [phone, setPhone] = useState(contact.phone ?? '')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  const save = async () => {
    setErr('')
    setBusy(true)
    const res = await saveContact(supabase, companyId, contact.id, { full_name: joinName(name, lastName), first_name: name, last_name: lastName, email, phone })
    setBusy(false)
    if (!res.ok) { setErr(t(`errors.${res.error}`)); return }
    onSaved(res.saved)
  }

  const id = contact.id
  const field: React.CSSProperties = { flex: '1 1 160px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }
  const lbl: React.CSSProperties = { fontSize: 12, color: 'rgb(var(--muted))' }
  return (
    <div data-testid={`customer-editor-${id}`} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', width: '100%' }}
      onKeyDown={(e) => { if (e.key === 'Escape') onCancel(); if (e.key === 'Enter') { e.preventDefault(); save() } }}>
      <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
        <label style={field}><span style={lbl}>{t('firstName')}</span>
          <input className="input" data-testid={`customer-edit-name-${id}`} value={name} maxLength={200} onChange={(e) => setName(e.target.value)} disabled={busy} autoFocus autoComplete="given-name" />
        </label>
        <label style={field}><span style={lbl}>{t('lastName')}</span>
          <input className="input" data-testid={`customer-edit-last-${id}`} value={lastName} maxLength={200} onChange={(e) => setLastName(e.target.value)} disabled={busy} autoComplete="family-name" />
        </label>
        <label style={field}><span style={lbl}>{t('email')}</span>
          <input className="input" type="email" data-testid={`customer-edit-email-${id}`} value={email} maxLength={254} onChange={(e) => setEmail(e.target.value)} disabled={busy} />
        </label>
        <label style={field}><span style={lbl}>{t('phone')}</span>
          <input className="input" type="tel" data-testid={`customer-edit-phone-${id}`} value={phone} maxLength={20} onChange={(e) => setPhone(e.target.value)} disabled={busy} placeholder="+421…" />
        </label>
      </div>
      <div style={{ display: 'flex', gap: 'var(--space-2)', alignItems: 'center', flexWrap: 'wrap' }}>
        <button type="button" className="btn btn-primary" data-testid={`customer-edit-save-${id}`} disabled={busy} onClick={save}>{t('save')}</button>
        <button type="button" className="btn btn-secondary" data-testid={`customer-edit-cancel-${id}`} disabled={busy} onClick={onCancel}>{t('cancel')}</button>
        {err && <span role="alert" data-testid={`customer-edit-error-${id}`} style={{ fontSize: 13, color: 'rgb(var(--danger))' }}>{err}</span>}
      </div>
    </div>
  )
}
