import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import {
  TRANSLATE_LIMITS, TRANSLATE_LOCALES, translateConfigured, translateTexts, type TranslateLocale,
} from '@/lib/i18n/translateTexts';

// Automatic translation of short guest-facing texts (extras, fees, packages, categories).
// Managers and admins only (they are the only ones who can save these texts). Sends only the
// texts themselves to OpenAI, never guest or booking data.
// Body: { source: 'en', targets: ['de', 'sk'], texts: ['Starlink', '…'] }
// Answer: { translations: { de: [...], sk: [...] } } in the order of `texts`.

export const runtime = 'nodejs';

const isLocale = (v: unknown): v is TranslateLocale =>
  typeof v === 'string' && (TRANSLATE_LOCALES as readonly string[]).includes(v);

export async function POST(request: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

  const { data: profile } = await supabase
    .from('staff_profiles')
    .select('company_id, role, can_manage, active')
    .eq('auth_user_id', user.id)
    .maybeSingle();
  if (!profile || profile.active === false || (profile.role !== 'admin' && !profile.can_manage)) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }

  let body: unknown;
  try { body = await request.json(); } catch { return NextResponse.json({ error: 'invalid_input' }, { status: 400 }); }
  const { source, targets, texts } = (body ?? {}) as { source?: unknown; targets?: unknown; texts?: unknown };
  if (!isLocale(source) || !Array.isArray(targets) || !targets.every(isLocale) || !Array.isArray(texts)
      || texts.length < 1 || texts.length > TRANSLATE_LIMITS.maxTexts
      || !texts.every((s) => typeof s === 'string' && s.length <= TRANSLATE_LIMITS.maxChars)
      || (texts as string[]).reduce((n, s) => n + s.length, 0) > TRANSLATE_LIMITS.maxTotal) {
    return NextResponse.json({ error: 'invalid_input' }, { status: 400 });
  }
  if (!translateConfigured()) return NextResponse.json({ error: 'not_configured' }, { status: 503 });

  try {
    const translations = await translateTexts(texts as string[], source, [...new Set(targets as TranslateLocale[])]);
    return NextResponse.json({ translations });
  } catch (e) {
    console.error('[translate] failed', (e as Error).message);
    return NextResponse.json({ error: 'failed' }, { status: 502 });
  }
}
