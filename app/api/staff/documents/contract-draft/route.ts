import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { extractText } from '@/lib/onboarding/extractText';
import { importConfigured } from '@/lib/onboarding/extractSettings';
import { contractDraft } from '@/lib/onboarding/contractDraft';
import { DOCS_BUCKET } from '@/lib/onboarding/documents';
import { profileCanSetup } from '@/lib/staff/setupPaths';

// "Start from my contract" (Epic setup item 22): a contract template draft from one of the
// company's stored documents (migration 168). Managers and admins only; the file is downloaded with
// the manager's own session (own company folder only). Nothing is published: the draft opens in the
// contract editor, where the manager previews and publishes it.
// Body: { id: string }. Answer: { body: string, locale: string | null, title: string }

export const runtime = 'nodejs';
export const maxDuration = 60;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(request: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

  const { data: profile } = await supabase
    .from('staff_profiles')
    .select('company_id, role, can_manage, can_setup, active')
    .eq('auth_user_id', user.id)
    .maybeSingle();
  if (!profile || profile.active === false || !profileCanSetup(profile) /* 254: set-up rights */) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }

  const body = (await request.json().catch(() => null)) as { id?: unknown } | null;
  const id = typeof body?.id === 'string' && UUID_RE.test(body.id) ? body.id : null;
  if (!id) return NextResponse.json({ error: 'invalid_input' }, { status: 400 });

  const { data: doc } = await supabase
    .from('company_documents')
    .select('file_name, storage_path, locale')
    .eq('company_id', profile.company_id as string)
    .eq('id', id)
    .maybeSingle();
  if (!doc) return NextResponse.json({ error: 'not_found' }, { status: 404 });
  if (!importConfigured()) return NextResponse.json({ error: 'not_configured' }, { status: 503 });

  const { data: blob } = await supabase.storage.from(DOCS_BUCKET).download(doc.storage_path as string);
  if (!blob) return NextResponse.json({ error: 'unreadable' }, { status: 422 });
  const text = await extractText((doc.file_name as string).slice(0, 120), new Uint8Array(await blob.arrayBuffer()));
  if (!('text' in text)) return NextResponse.json({ error: text.error }, { status: 422 });

  try {
    const draft = await contractDraft(text.text);
    const title = (text.text.split('\n').map((l) => l.trim()).find(Boolean) ?? '').slice(0, 120);
    return NextResponse.json({ body: draft, locale: doc.locale ?? null, title });
  } catch (e) {
    console.error('[contract-draft] failed', (e as Error).message);
    return NextResponse.json({ error: 'failed' }, { status: 502 });
  }
}
