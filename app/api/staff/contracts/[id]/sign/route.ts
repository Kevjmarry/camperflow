import { NextResponse } from 'next/server'
import { emailClient } from '@/lib/email/send'
import { createClient } from '@/lib/supabase/server'
import { renderContractPdf } from '@/lib/contracts/renderPdf'
import { auditPage, ID_DOCUMENT_TYPES, signedContractEmail, type IdDocumentType } from '@/lib/contracts/audit'
import { loadGuestMessageSetting, withOwnText } from '@/lib/guestMessages/settings'
import {
  clientInfo, contractFooter, isUuid, loadContract, parseSignaturePng, parseValues, renderPresign, sha256,
} from '@/lib/contracts/signing'

// Digital contracts (migration 109): signs a draft contract on the tablet.
// 1. Re-creates the PDF the renter was shown from the same values; its SHA-256 must match the hash
//    the tablet got from /document (otherwise the text changed after it was shown → 409).
// 2. Renders the signed PDF: both signatures plus a signing-evidence page (names, ID check,
//    consent, server time, device, IP, the pre-sign hash).
// 3. Uploads the two signature images and the PDF under {company}/{booking}/contracts/{id}/
//    (insert-only storage: files can't be overwritten or deleted), then sign_contract() records it.
// 4. E-mails the signed PDF to the renter (durable medium) and logs 'emailed'.
// Runs with the staff member's session (RLS, own company only); no service-role key.

export const runtime = 'nodejs'

interface Input {
  values?: unknown
  guestName?: unknown
  staffName?: unknown
  guestSignature?: unknown
  staffSignature?: unknown
  consentText?: unknown
  presignSha256?: unknown
  idDocumentType?: unknown
  idDocumentLast4?: unknown
}

const str = (v: unknown, max: number) => (typeof v === 'string' && v.trim().length >= 1 && v.trim().length <= max ? v.trim() : null)

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  if (!isUuid(id)) return NextResponse.json({ error: 'not_found' }, { status: 404 })

  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })

  const input = ((await request.json().catch(() => null)) ?? {}) as Input
  const values = parseValues(input.values)
  const guestName = str(input.guestName, 200)
  const staffName = str(input.staffName, 200)
  const consentText = str(input.consentText, 1000)
  const presignSha256 = typeof input.presignSha256 === 'string' && /^[0-9a-f]{64}$/.test(input.presignSha256) ? input.presignSha256 : null
  const idType = ID_DOCUMENT_TYPES.includes(input.idDocumentType as IdDocumentType) ? (input.idDocumentType as IdDocumentType) : null
  const idLast4 = typeof input.idDocumentLast4 === 'string' && /^[A-Za-z0-9]{1,4}$/.test(input.idDocumentLast4) ? input.idDocumentLast4.toUpperCase() : null
  const guestPng = parseSignaturePng(input.guestSignature)
  const staffPng = parseSignaturePng(input.staffSignature)
  if (!values || !guestName || !staffName || !consentText || !presignSha256 || !idType || !idLast4 || !guestPng || !staffPng) {
    return NextResponse.json({ error: 'invalid_input' }, { status: 400 })
  }

  const contract = await loadContract(supabase, id)
  if (!contract) return NextResponse.json({ error: 'not_found' }, { status: 404 })
  if (contract.status !== 'draft') return NextResponse.json({ error: 'not_draft' }, { status: 409 })

  const { data: settings } = await supabase
    .from('company_settings')
    .select('name, company_timezone, widget_request_email, contract_signing_mode, contract_signing_mode_company')
    .eq('id', contract.companyId)
    .maybeSingle()
  const mode = contract.variant === 'company' ? settings?.contract_signing_mode_company : settings?.contract_signing_mode
  if ((mode ?? 'tablet') !== 'tablet') return NextResponse.json({ error: 'paper_mode' }, { status: 409 })
  let timeZone = settings?.company_timezone || 'UTC'
  try { new Intl.DateTimeFormat('en', { timeZone }) } catch { timeZone = 'UTC' }

  // 1. What the renter saw must be what gets signed.
  if (sha256(await renderPresign(contract, values)) !== presignSha256) {
    return NextResponse.json({ error: 'document_changed' }, { status: 409 })
  }

  // 2. The signed PDF with the evidence page.
  const { ip, userAgent } = clientInfo(request.headers)
  const signedAt = new Date()
  const termsVersion = typeof values['terms.version'] === 'string' ? values['terms.version'] : null
  const pdf = await renderContractPdf({
    body: contract.templateBody,
    values,
    footer: contractFooter(contract),
    signatures: { renter: guestPng, staff: staffPng },
    fixedDate: signedAt,
    audit: auditPage({
      locale: contract.locale, timeZone, contractId: contract.id, bookingNumber: contract.bookingNumber,
      templateTitle: contract.templateTitle, templateVersion: contract.templateVersion, termsVersion,
      renterName: guestName, idDocumentType: idType, idDocumentLast4: idLast4, staffName, consentText,
      signedAt, ip, userAgent, presignSha256,
    }),
  })
  const pdfSha256 = sha256(pdf)

  // 3. Store the files (new names each attempt: storage is insert-only), then record the signing.
  const prefix = `${contract.companyId}/${contract.bookingId}/contracts/${contract.id}/`
  const stamp = signedAt.getTime()
  const paths = {
    guest: `${prefix}renter-signature-${stamp}.png`,
    staff: `${prefix}staff-signature-${stamp}.png`,
    pdf: `${prefix}contract-${stamp}.pdf`,
  }
  const bucket = supabase.storage.from('booking-documents')
  for (const [path, bytes, type] of [
    [paths.guest, guestPng, 'image/png'],
    [paths.staff, staffPng, 'image/png'],
    [paths.pdf, pdf, 'application/pdf'],
  ] as const) {
    const up = await bucket.upload(path, bytes, { contentType: type, upsert: false })
    if (up.error) {
      console.error('[contract sign] upload failed', up.error.message)
      return NextResponse.json({ error: 'upload_failed' }, { status: 500 })
    }
  }

  const { data: signed, error } = await supabase.rpc('sign_contract', {
    p_contract_id: contract.id,
    p_values: values,
    p_guest_name: guestName,
    p_staff_name: staffName,
    p_guest_signature_path: paths.guest,
    p_staff_signature_path: paths.staff,
    p_pdf_path: paths.pdf,
    p_pdf_sha256: pdfSha256,
    p_consent_text: consentText,
    p_presign_sha256: presignSha256,
    p_id_document_type: idType,
    p_id_document_last4: idLast4,
    p_ip: ip,
    p_user_agent: userAgent,
  })
  if (error || !signed?.ok) {
    const code = (signed?.error as string | undefined) ?? 'sign_failed'
    return NextResponse.json({ error: code }, { status: code === 'not_draft' || code === 'paper_mode' ? 409 : 400 })
  }

  // 4. Send the signed PDF to the renter.
  let emailed = false
  const [{ data: renter }, { data: booking }, { data: company }] = await Promise.all([
    supabase.from('booking_renters').select('email').eq('booking_id', contract.bookingId).eq('company_id', contract.companyId).maybeSingle(),
    supabase.from('bookings').select('customer_email').eq('id', contract.bookingId).eq('company_id', contract.companyId).maybeSingle(),
    supabase.from('companies').select('name, email').eq('id', contract.companyId).maybeSingle(),
  ])
  const to = renter?.email || booking?.customer_email || null
  // Guest messages (203): the company's own text, or no automatic copy when switched off (the
  // "E-mail contract" button on the booking still sends it).
  const gm = await loadGuestMessageSetting(supabase, contract.companyId, 'contract_copy', contract.locale)
  if (to && process.env.RESEND_API_KEY && gm.autoSend) {
    const companyName = settings?.name?.trim() || company?.name || ''
    const replyTo = settings?.widget_request_email?.trim() || company?.email || null
    const mail = withOwnText(signedContractEmail(contract.locale, { name: guestName, booking: contract.bookingNumber, company: companyName }), gm.text,
      { customer_name: guestName, booking_code: contract.bookingNumber, company_name: companyName })
    const result = await emailClient().emails.send({
      from: process.env.EMAIL_FROM ?? 'noreply@camperflow.io',
      to,
      ...(replyTo ? { replyTo } : {}),
      subject: mail.subject,
      text: mail.text,
      attachments: [{ filename: `${contract.bookingNumber}-contract.pdf`, content: Buffer.from(pdf) }],
    })
    if (result.error) {
      console.error('[contract sign] email failed', result.error)
    } else {
      emailed = true
      await supabase.rpc('log_contract_event', {
        p_contract_id: contract.id, p_event: 'emailed', p_detail: { to, message_id: result.data?.id ?? null },
      })
    }
  }

  return NextResponse.json({ ok: true, pdfSha256, emailed })
}
