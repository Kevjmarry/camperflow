import { createServiceClient } from '@/lib/supabase/server';
import { NextRequest, NextResponse } from 'next/server';
import { readGuestToken, guestBookingArgs } from '@/lib/guest/guestAccess';
import { emailClient } from '@/lib/email/send';

export async function POST(req: NextRequest) {
  let code: string | undefined;
  let token: string | null = null;
  let message: string | undefined;

  try {
    const body = await req.json();
    code = typeof body.code === 'string' ? body.code.trim() : undefined;
    token = readGuestToken(typeof body.token === 'string' ? body.token : undefined);
    message = typeof body.message === 'string' ? body.message.trim() : undefined;
  } catch {
    return NextResponse.json({ error: 'invalid_body' }, { status: 400 });
  }

  if (!code || !message) {
    return NextResponse.json({ error: 'missing_fields' }, { status: 400 });
  }

  if (message.length > 5000) {
    return NextResponse.json({ error: 'message_too_long' }, { status: 400 });
  }

  const supabase = createServiceClient();

  // Verify booking exists (number + the link's token) and get company_id + fields needed for the email
  const { data: booking, error: bookingErr } = await supabase
    .rpc('get_guest_booking', guestBookingArgs(code, token))
    .maybeSingle<{ company_id: string | null; customer_name: string | null; vehicle_id: string | null }>();

  if (bookingErr || !booking) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }

  const { error: insertErr } = await supabase
    .from('guest_feedback')
    .insert({
      booking_code: code,
      company_id: booking.company_id ?? null,
      message,
    });

  if (insertErr) {
    return NextResponse.json({ error: 'db_error' }, { status: 500 });
  }

  // Awaited (a serverless function may stop once it has answered), but an e-mail failure must
  // not affect the guest's response.
  await sendFeedbackEmail(supabase, booking, code, message).catch((err) => {
    console.error('[feedback] email notification failed', err);
  });

  return NextResponse.json({ ok: true });
}

async function sendFeedbackEmail(
  supabase: ReturnType<typeof createServiceClient>,
  booking: { company_id: string | null; customer_name: string | null; vehicle_id: string | null },
  code: string,
  message: string,
) {
  const apiKey = process.env.RESEND_API_KEY;
  const fromEmail = process.env.EMAIL_FROM;
  if (!apiKey || !fromEmail || !booking.company_id) return;

  const { data: company } = await supabase
    .from('companies')
    .select('email')
    .eq('id', booking.company_id)
    .maybeSingle();

  const toEmail = company?.email;
  if (!toEmail) return;

  let vehicleName: string | null = null;
  if (booking.vehicle_id) {
    const { data: vehicle } = await supabase
      .from('vehicles')
      .select('name')
      .eq('id', booking.vehicle_id)
      .maybeSingle();
    vehicleName = vehicle?.name ?? null;
  }

  const lines = [
    `Booking: ${code}`,
    booking.customer_name ? `Customer: ${booking.customer_name}` : null,
    vehicleName ? `Vehicle: ${vehicleName}` : null,
    '',
    'Message:',
    message,
    '',
    `Received: ${new Date().toISOString()}`,
  ]
    .filter((l) => l !== null)
    .join('\n');

  const result = await emailClient().emails.send({
    from: fromEmail,
    to: toEmail,
    subject: 'New guest feedback received',
    text: lines,
  });
  if (result.error) console.error('[feedback] email failed', result.error);
}
