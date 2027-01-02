import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { IMPORT_LIMITS, extractText } from '@/lib/onboarding/extractText';
import { extractSettings, importConfigured, mergeSources } from '@/lib/onboarding/extractSettings';
import { DOCS_BUCKET, DOC_MAX_READ, WEBSITE_SUFFIX } from '@/lib/onboarding/documents';
import { profileCanSetup } from '@/lib/staff/setupPaths';

// "Your documents" (migration 168), setup step 1: reads the company's stored documents and answers
// with suggested settings, each with the sentence it came from. Managers and admins only. The files
// are downloaded with the manager's own session (storage rules: own company folder, managers), so
// no other company's file can be read; only their text goes to OpenAI. Nothing is saved here except
// the documents' "read at" time: the manager checks every value (✓ keep / ✗ correct) and saves on
// the client. Body: { ids: string[] } (1 to 5 stored documents).
// Answer: { suggestions: [{ field, value, quote, file }], files: [{ id, name, ok, error? }] }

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
  const companyId = profile.company_id as string;

  const body = (await request.json().catch(() => null)) as { ids?: unknown } | null;
  const ids = Array.isArray(body?.ids) ? body!.ids.filter((x): x is string => typeof x === 'string' && UUID_RE.test(x)) : [];
  if (ids.length < 1 || ids.length > DOC_MAX_READ) return NextResponse.json({ error: 'invalid_input' }, { status: 400 });

  const { data: rows, error } = await supabase
    .from('company_documents')
    .select('id, file_name, storage_path')
    .eq('company_id', companyId)
    .in('id', ids);
  if (error) return NextResponse.json({ error: 'failed' }, { status: 500 });
  if (!rows || rows.length === 0) return NextResponse.json({ error: 'not_found' }, { status: 404 });
  if (!importConfigured()) return NextResponse.json({ error: 'not_configured' }, { status: 503 });

  const results = await Promise.all(rows.map(async (r) => {
    const { data: blob } = await supabase.storage.from(DOCS_BUCKET).download(r.storage_path as string);
    if (!blob) return { id: r.id as string, result: { name: r.file_name as string, error: 'unreadable' as const } };
    return { id: r.id as string, result: await extractText((r.file_name as string).slice(0, 120), new Uint8Array(await blob.arrayBuffer())) };
  }));

  // Cap the text sent per run (cost stays at a few cents).
  let budget: number = IMPORT_LIMITS.maxChars;
  const docs: { name: string; text: string }[] = [];
  // The company's own documents first, so a long website text never crowds out the T&Cs.
  const ordered = [...results].sort((a, b) => Number(a.result.name.endsWith(WEBSITE_SUFFIX)) - Number(b.result.name.endsWith(WEBSITE_SUFFIX)));
  for (const { result } of ordered) {
    if (!('text' in result) || budget <= 0) continue;
    const text = result.text.slice(0, budget);
    budget -= text.length;
    docs.push({ name: result.name, text });
  }
  const files = results.map(({ id, result }) => ('text' in result
    ? { id, name: result.name, ok: true }
    : { id, name: result.name, ok: false, error: result.error }));
  if (docs.length === 0) return NextResponse.json({ suggestions: [], files });

  try {
    // "Set up from your website": the website is read on its own, so where it disagrees with the
    // T&Cs or contract the manager sees both (the documents win; the website fills the gaps).
    const siteDocs = docs.filter((d) => d.name.endsWith(WEBSITE_SUFFIX));
    const ownDocs = docs.filter((d) => !d.name.endsWith(WEBSITE_SUFFIX));
    const suggestions = siteDocs.length && ownDocs.length
      ? mergeSources(...(await Promise.all([extractSettings(ownDocs), extractSettings(siteDocs)])))
      : await extractSettings(docs);
    const readIds = files.filter((f) => f.ok).map((f) => f.id);
    if (readIds.length) {
      await supabase.from('company_documents').update({ read_at: new Date().toISOString() }).eq('company_id', companyId).in('id', readIds);
    }
    return NextResponse.json({ suggestions, files });
  } catch (e) {
    console.error('[documents-read] failed', (e as Error).message);
    return NextResponse.json({ error: 'failed', files }, { status: 502 });
  }
}
