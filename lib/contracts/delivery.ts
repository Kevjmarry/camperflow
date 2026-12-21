import type { SupabaseClient } from '@supabase/supabase-js'
import { emailClient } from '@/lib/email/send'
import { signedContractEmail } from './audit'
import { loadGuestMessageSetting, withOwnText } from '@/lib/guestMessages/settings'

// Digital contracts, PR C3 (migration 118): e-mails a signed contract (tablet or paper) to the
// renter: the signed PDF, plus the photographed signed pages for a paper contract. Used by
// paper signing and by "send again". Runs with the staff member's session (RLS, own company).

const MAX_ATTACHMENTS = 25 * 1024 * 1024

/** `automatic`: sent by CamperFlow after signing (Guest messages 203 can switch that off); the
 *  staff "E-mail contract" button always sends. */
export async function sendSignedContract(supabase: SupabaseClient, contractId: string, opts: { automatic?: boolean } = {}): Promise<{ emailed: boolean; to: string | null }> {
  const { data: c } = await supabase
    .from('contracts').select('id, company_id, booking_id, status, locale, pdf_path')
    .eq('id', contractId).maybeSingle()
  if (!c || c.status !== 'signed' || !c.pdf_path) return { emailed: false, to: null }

  const [{ data: renter }, { data: booking }, { data: company }, { data: settings }, { data: guest }, { data: scans }] = await Promise.all([
    supabase.from('booking_renters').select('email').eq('booking_id', c.booking_id).eq('company_id', c.company_id).maybeSingle(),
    supabase.from('bookings').select('booking_number, customer_email').eq('id', c.booking_id).eq('company_id', c.company_id).maybeSingle(),
    supabase.from('companies').select('name, email').eq('id', c.company_id).maybeSingle(),
    supabase.from('company_settings').select('name, widget_request_email').eq('id', c.company_id).maybeSingle(),
    supabase.from('contract_signatures').select('signer_name').eq('contract_id', c.id).eq('company_id', c.company_id).eq('signer_role', 'guest').maybeSingle(),
    supabase.from('contract_paper_scans').select('page_no, path').eq('contract_id', c.id).eq('company_id', c.company_id).order('page_no'),
  ])
  const to = renter?.email || booking?.customer_email || null
  if (!to || !booking || !process.env.RESEND_API_KEY) return { emailed: false, to }
  const setting = await loadGuestMessageSetting(supabase, c.company_id, 'contract_copy', c.locale)
  if (opts.automatic && !setting.autoSend) return { emailed: false, to }

  const bucket = supabase.storage.from('booking-documents')
  const pdf = await bucket.download(c.pdf_path)
  if (pdf.error || !pdf.data) return { emailed: false, to }
  const attachments = [{ filename: `${booking.booking_number}-contract.pdf`, content: Buffer.from(await pdf.data.arrayBuffer()) }]
  let size = attachments[0].content.length
  for (const s of scans ?? []) {
    const file = await bucket.download(s.path as string)
    if (file.error || !file.data) continue
    const bytes = Buffer.from(await file.data.arrayBuffer())
    if (size + bytes.length > MAX_ATTACHMENTS) break
    size += bytes.length
    const ext = String(s.path).split('.').pop() || 'jpg'
    attachments.push({ filename: `${booking.booking_number}-signed-page-${s.page_no}.${ext}`, content: bytes })
  }

  const companyName = settings?.name?.trim() || company?.name || ''
  const replyTo = settings?.widget_request_email?.trim() || company?.email || null
  const mail = withOwnText(signedContractEmail(c.locale, { name: guest?.signer_name ?? '', booking: booking.booking_number, company: companyName }), setting.text,
    { customer_name: guest?.signer_name ?? null, booking_code: booking.booking_number, company_name: companyName })
  const result = await emailClient().emails.send({
    from: process.env.EMAIL_FROM ?? 'noreply@camperflow.io',
    to,
    ...(replyTo ? { replyTo } : {}),
    subject: mail.subject,
    text: mail.text,
    attachments,
  })
  if (result.error) {
    console.error('[contract email] failed', result.error)
    return { emailed: false, to }
  }
  await supabase.rpc('log_contract_event', {
    p_contract_id: c.id, p_event: 'emailed', p_detail: { to, message_id: result.data?.id ?? null, pages: attachments.length - 1 },
  })
  return { emailed: true, to }
}
