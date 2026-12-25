import { NextResponse } from 'next/server';
import * as Sentry from '@sentry/nextjs';
import { createClient } from '@/lib/supabase/server';
import { SENTRY_DSN } from '@/lib/sentry/options';

// Error alerts check (Kevin 2026-12-25): a company admin sends one test error from Company
// settings → Advanced, to confirm the alert e-mail arrives. No company or personal data is sent
// (the error text is fixed; Sentry's scrubbing still applies). Off where no DSN is set (previews, CI).

export async function POST() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  const { data: profile } = await supabase.from('staff_profiles').select('role').eq('auth_user_id', user.id).maybeSingle();
  if (profile?.role !== 'admin') return NextResponse.json({ error: 'forbidden' }, { status: 403 });

  if (!SENTRY_DSN) return NextResponse.json({ ok: true, enabled: false });
  Sentry.captureException(new Error('CamperFlow test error (sent from Company settings to check error alerts)'));
  await Sentry.flush(3000);
  return NextResponse.json({ ok: true, enabled: true });
}
