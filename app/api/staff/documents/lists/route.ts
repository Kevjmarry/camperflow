import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { IMPORT_LIMITS, extractText } from '@/lib/onboarding/extractText';
import { importConfigured } from '@/lib/onboarding/extractSettings';
import { extractLists, LIST_KINDS, type ListKind } from '@/lib/onboarding/extractLists';
import { fetchPublicPage } from '@/lib/onboarding/fetchPage';
import { DOCS_BUCKET, DOC_MAX_READ } from '@/lib/onboarding/documents';
import { profileCanSetup } from '@/lib/staff/setupPaths';

// Epic setup items 20 + 32b: lists found in the company's stored documents (FAQ, extras, prices) or
// in its public FAQ web page (FAQ only). Managers and admins only. Stored files are downloaded with
// the manager's own session (own company folder); the web page is fetched by fetchPublicPage
// (public addresses only, size and time limits). Only text goes to OpenAI. Nothing is saved here:
// the manager ticks ✓ / corrects ✗ each row on the client, and saves through the normal pages.
// Body: { source: 'docs', kinds: ListKind[] } (the company's newest stored documents, up to 5)
//    or { source: 'url', url: string } (FAQ only).
// Answer: { faq, extras, prices, files?: [{ name, ok }] } or { error }.

export const runtime = 'nodejs';
export const maxDuration = 60;

export async function POST(request: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

  const { data: profile } = await supabase
    .from('staff_profiles')
    .select('company_id, role, can_manage, can_setup, active')
    .eq('auth_user_id', user.id)
    .maybeSingle();
  if (!profile || profile.active === false || (profile.role !== 'admin' && !profile.can_manage)) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }
  const companyId = profile.company_id as string;

  const body = (await request.json().catch(() => null)) as { source?: unknown; kinds?: unknown; url?: unknown } | null;
  if (!importConfigured()) return NextResponse.json({ error: 'not_configured' }, { status: 503 });

  // 254: price, extra and FAQ lists feed the set-up pages; the van list (Vehicles page) stays manager-level.
  const canSetup = profileCanSetup(profile);
  if (body?.source === 'url') {
    if (!canSetup) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    if (typeof body.url !== 'string' || body.url.length > 500) return NextResponse.json({ error: 'bad_url' }, { status: 400 });
    const page = await fetchPublicPage(body.url);
    if ('error' in page) return NextResponse.json({ error: page.error }, { status: page.error === 'bad_url' || page.error === 'blocked_url' ? 400 : 422 });
    try {
      const lists = await extractLists([{ name: new URL(page.url).hostname, text: page.text }], ['faq']);
      return NextResponse.json(lists);
    } catch (e) {
      console.error('[documents-lists] url failed', (e as Error).message);
      return NextResponse.json({ error: 'failed' }, { status: 502 });
    }
  }

  if (body?.source !== 'docs') return NextResponse.json({ error: 'invalid_input' }, { status: 400 });
  const kinds = (Array.isArray(body.kinds) ? body.kinds : []).filter((k): k is ListKind => (LIST_KINDS as readonly unknown[]).includes(k));
  if (kinds.length === 0) return NextResponse.json({ error: 'invalid_input' }, { status: 400 });
  if (!canSetup && kinds.some((k) => k !== 'vans')) return NextResponse.json({ error: 'forbidden' }, { status: 403 });

  const { data: all, error } = await supabase
    .from('company_documents')
    .select('id, file_name, storage_path')
    .eq('company_id', companyId)
    .order('uploaded_at', { ascending: false })
    .limit(30);
  if (error) return NextResponse.json({ error: 'failed' }, { status: 500 });
  // The newest copy of each file only (reading the website again stores a new copy), up to 5.
  const seen = new Set<string>();
  const rows = (all ?? []).filter((r) => { const k = r.file_name as string; if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, DOC_MAX_READ);
  if (rows.length === 0) return NextResponse.json({ error: 'no_documents' }, { status: 404 });

  const results = await Promise.all(rows.map(async (r) => {
    const { data: blob } = await supabase.storage.from(DOCS_BUCKET).download(r.storage_path as string);
    if (!blob) return { name: r.file_name as string, error: 'unreadable' as const };
    return extractText((r.file_name as string).slice(0, 120), new Uint8Array(await blob.arrayBuffer()));
  }));
  let budget: number = IMPORT_LIMITS.maxChars;
  const docs: { name: string; text: string }[] = [];
  for (const res of results) {
    if (!('text' in res) || budget <= 0) continue;
    const text = res.text.slice(0, budget);
    budget -= text.length;
    docs.push({ name: res.name, text });
  }
  const files = results.map((res) => ({ name: res.name, ok: 'text' in res }));
  if (docs.length === 0) return NextResponse.json({ faq: [], extras: [], prices: [], files });
  try {
    return NextResponse.json({ ...(await extractLists(docs, kinds)), files });
  } catch (e) {
    console.error('[documents-lists] docs failed', (e as Error).message);
    return NextResponse.json({ error: 'failed', files }, { status: 502 });
  }
}
