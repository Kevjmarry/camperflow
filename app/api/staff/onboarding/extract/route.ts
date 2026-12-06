import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { IMPORT_LIMITS, extractText } from '@/lib/onboarding/extractText';
import { extractSettings, importConfigured } from '@/lib/onboarding/extractSettings';

// "Speed up setup": reads the company's own T&Cs / contract and answers with suggested settings,
// each with the sentence it came from. Managers and admins only. Files are read in memory and
// discarded; only their text goes to OpenAI. Nothing is saved here: the manager reviews the
// suggestions and saves them with their own session on the client.
// Body: multipart form-data, field "files" (PDF, DOCX, TXT; up to 3 files, 5 MB each).
// Answer: { suggestions: [{ field, value, quote, file }], files: [{ name, ok, error? }] }

export const runtime = 'nodejs';
export const maxDuration = 60;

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

  let form: FormData;
  try { form = await request.formData(); } catch { return NextResponse.json({ error: 'invalid_input' }, { status: 400 }); }
  const files = form.getAll('files').filter((f): f is File => typeof f === 'object' && f !== null && 'arrayBuffer' in f);
  if (files.length < 1 || files.length > IMPORT_LIMITS.maxFiles || files.some((f) => f.size > IMPORT_LIMITS.maxBytes)) {
    return NextResponse.json({ error: 'invalid_input' }, { status: 400 });
  }
  if (!importConfigured()) return NextResponse.json({ error: 'not_configured' }, { status: 503 });

  const results = await Promise.all(files.map(async (f) => extractText(f.name.slice(0, 120), new Uint8Array(await f.arrayBuffer()))));
  // Cap the text sent per run (cost stays at a few cents).
  let budget: number = IMPORT_LIMITS.maxChars;
  const docs: { name: string; text: string }[] = [];
  for (const r of results) {
    if (!('text' in r) || budget <= 0) continue;
    const text = r.text.slice(0, budget);
    budget -= text.length;
    docs.push({ name: r.name, text });
  }
  const fileStatus = results.map((r) => ('text' in r ? { name: r.name, ok: true } : { name: r.name, ok: false, error: r.error }));
  if (docs.length === 0) return NextResponse.json({ suggestions: [], files: fileStatus });

  try {
    const suggestions = await extractSettings(docs);
    return NextResponse.json({ suggestions, files: fileStatus });
  } catch (e) {
    console.error('[onboarding-extract] failed', (e as Error).message);
    return NextResponse.json({ error: 'failed', files: fileStatus }, { status: 502 });
  }
}
