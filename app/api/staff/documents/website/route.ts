import { createHash, randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { crawlSite } from '@/lib/onboarding/crawlSite';
import { DOCS_BUCKET, WEBSITE_SUFFIX, docPath, guessKind, isDocLocale } from '@/lib/onboarding/documents';
import { profileCanSetup } from '@/lib/staff/setupPaths';

// "Set up from your website" (Your documents): reads the company's own public website once and
// keeps it as stored documents, so everything that reads documents works on it (the settings
// check, the "Found in your documents" lists for prices, extras, FAQ and vans):
//   - "<site> website.txt": the text of the home page and up to 14 useful pages, photos as
//     "[photo: …]" lines;
//   - up to 3 PDFs linked on the site (T&Cs, price list), each as its own document.
// Managers and admins only; saved with the manager's own session (storage rules: own company
// folder), so it can only go into their own company. 3 website reads a day per company (counted
// from the stored website documents). Nothing goes to OpenAI here: reading happens when the
// manager presses Read. Body: { url }. Answer: { document, pages, pdfs, photos, widgets } or { error }.

export const runtime = 'nodejs';
export const maxDuration = 60;

const DAILY_READS = 3;
const STATUS: Record<string, number> = { bad_url: 400, blocked_url: 400, robots_blocked: 422, unreachable: 422, too_large: 422, not_html: 422 };

export async function POST(request: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

  const { data: profile } = await supabase
    .from('staff_profiles')
    .select('company_id, profile_id, role, can_manage, can_setup, active')
    .eq('auth_user_id', user.id)
    .maybeSingle();
  if (!profile || profile.active === false || !profileCanSetup(profile) /* 254: set-up rights */) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }
  const companyId = profile.company_id as string;

  const body = (await request.json().catch(() => null)) as { url?: unknown } | null;
  if (typeof body?.url !== 'string' || !body.url.trim() || body.url.length > 500) return NextResponse.json({ error: 'bad_url' }, { status: 400 });

  const since = new Date(Date.now() - 86_400_000).toISOString();
  const { count } = await supabase.from('company_documents').select('id', { count: 'exact', head: true })
    .eq('company_id', companyId).eq('kind', 'other').like('file_name', `%${WEBSITE_SUFFIX}`).gte('uploaded_at', since);
  if ((count ?? 0) >= DAILY_READS) return NextResponse.json({ error: 'limit', max: DAILY_READS }, { status: 429 });

  const site = await crawlSite(body.url);
  if ('error' in site) return NextResponse.json({ error: site.error }, { status: STATUS[site.error] ?? 422 });
  if (site.text.length < 20) return NextResponse.json({ error: 'not_html' }, { status: 422 });

  const locale = isDocLocale(site.lang) ? site.lang : null;
  const { data: existing } = await supabase.from('company_documents').select('sha256').eq('company_id', companyId);
  const known = new Set((existing ?? []).map((r) => r.sha256 as string));

  const store = async (fileName: string, bytes: Uint8Array, mime: string, kind: string) => {
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    if (known.has(sha256) && !fileName.endsWith(WEBSITE_SUFFIX)) return { skipped: true as const };
    const id = randomUUID();
    const path = docPath(companyId, id, fileName);
    const { error: upErr } = await supabase.storage.from(DOCS_BUCKET).upload(path, bytes, { contentType: mime, upsert: false });
    if (upErr) return { error: upErr.message };
    const { data, error } = await supabase.from('company_documents').insert({
      id, company_id: companyId, kind, locale, file_name: fileName.slice(0, 200), storage_path: path,
      mime_type: mime, size_bytes: bytes.length, sha256, uploaded_by: profile.profile_id ?? null,
    }).select('id, kind, locale, file_name').single();
    if (error) { await supabase.storage.from(DOCS_BUCKET).remove([path]); return { error: error.message }; }
    known.add(sha256);
    return { doc: data as { id: string; kind: string; locale: string | null; file_name: string } };
  };

  const header = `${site.host}\n${site.pages.filter((p) => p.ok).map((p) => p.url).join('\n')}\n\n`;
  const main = await store(`${site.host}${WEBSITE_SUFFIX}`, new TextEncoder().encode(header + site.text), 'text/plain', 'other');
  if (!('doc' in main)) {
    console.error('[documents-website] store failed', 'error' in main ? main.error : 'skipped');
    return NextResponse.json({ error: 'failed' }, { status: 500 });
  }
  const pdfs: { id: string; name: string; kind: string }[] = [];
  for (const p of site.pdfs) {
    const hint = `${p.name} ${p.label}`;
    const kind = /(zmluv|smlouv|vertrag|umow|umów|contract|agreement|cen|price|preis|tarif|cennik|podmienk|podmínk|bedingung|regulamin|terms|vop|agb)/i.test(hint) ? guessKind(hint) : 'other';
    const res = await store(p.name, p.bytes, 'application/pdf', kind);
    if ('doc' in res && res.doc) pdfs.push({ id: res.doc.id, name: res.doc.file_name, kind });
  }
  return NextResponse.json({
    document: main.doc, pages: site.pages.filter((p) => p.ok).length, pdfs, photos: site.photos, widgets: site.widgets,
  });
}
