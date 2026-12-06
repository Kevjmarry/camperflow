import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { LEGAL_BUCKET } from '@/lib/legal/terms';
import { IMPORT_LIMITS, extractText } from '@/lib/onboarding/extractText';
import { extractSettings, importConfigured, type Suggestion } from '@/lib/onboarding/extractSettings';
import { CHECK_COLUMNS, CHECK_FIELDS, compareDocuments, type CheckField, type DocSource } from '@/lib/onboarding/consistency';

// "Check my documents against my settings". Managers and admins only. Reads the company's
// published T&Cs (PDF) and contract templates (text) with the manager's own session, plus any
// files uploaded for checking before publishing; finds the values with the same step as the
// document import (every value quotes its sentence) and compares them with the settings.
// Nothing is stored. Body: multipart form-data, optional field "files" (up to 3).
// Answer: { rows: CheckRow[], sources: { terms, contract[], upload[] } }

export const runtime = 'nodejs';
export const maxDuration = 60;

type Doc = { name: string; text: string };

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
  const companyId = profile.company_id as string;

  let form: FormData | null = null;
  try { form = await request.formData(); } catch { form = null; }
  const files = (form?.getAll('files') ?? []).filter((f): f is File => typeof f === 'object' && f !== null && 'arrayBuffer' in f);
  if (files.length > IMPORT_LIMITS.maxFiles || files.some((f) => f.size > IMPORT_LIMITS.maxBytes)) {
    return NextResponse.json({ error: 'invalid_input' }, { status: 400 });
  }
  if (!importConfigured()) return NextResponse.json({ error: 'not_configured' }, { status: 503 });

  const [company, settings, live] = await Promise.all([
    supabase.from('companies').select('name, address, email, registration_id, vat_id').eq('id', companyId).maybeSingle(),
    supabase.from('company_settings')
      .select('pickup_time, dropoff_time, final_payment_due_days, driver_min_age, driver_max_age, driver_min_licence_years, default_guest_language')
      .eq('id', companyId).maybeSingle(),
    supabase.from('legal_documents')
      .select('id, kind, variant, locale, version, title, storage_path, template_body')
      .eq('company_id', companyId).is('retired_at', null),
  ]);
  const lang = (settings.data as { default_guest_language?: string } | null)?.default_guest_language ?? 'en';
  const docs = (live.data ?? []) as { kind: string; variant: string | null; locale: string; version: number; title: string; storage_path: string | null; template_body: string | null }[];
  // One document per kind/variant, in the company's main guest language when there is one.
  const pick = (list: typeof docs) => list.find((d) => d.locale === lang) ?? list[0];

  const sources: { terms: string | null; contract: string[]; upload: string[] } = { terms: null, contract: [], upload: [] };
  const texts: Partial<Record<DocSource, Doc[]>> = {};

  const terms = pick(docs.filter((d) => d.kind === 'terms'));
  if (terms?.storage_path) {
    const { data } = await supabase.storage.from(LEGAL_BUCKET).download(terms.storage_path);
    if (data) {
      const name = `${terms.title} v${terms.version} (${terms.locale})`;
      const r = await extractText(`${name}.pdf`, new Uint8Array(await data.arrayBuffer()));
      if ('text' in r) { texts.terms = [{ name, text: r.text }]; sources.terms = name; }
    }
  }
  for (const variant of ['individual', 'company']) {
    const c = pick(docs.filter((d) => d.kind === 'contract' && d.variant === variant));
    if (c?.template_body) {
      const name = `${c.title} v${c.version} (${c.locale}, ${variant})`;
      (texts.contract ??= []).push({ name, text: c.template_body });
      sources.contract.push(name);
    }
  }
  const uploaded = await Promise.all(files.map(async (f) => extractText(f.name.slice(0, 120), new Uint8Array(await f.arrayBuffer()))));
  for (const r of uploaded) if ('text' in r) { (texts.upload ??= []).push({ name: r.name, text: r.text }); sources.upload.push(r.name); }
  const fileStatus = uploaded.map((r) => ('text' in r ? { name: r.name, ok: true } : { name: r.name, ok: false, error: r.error }));

  if (!texts.terms && !texts.contract && !texts.upload) {
    return NextResponse.json({ error: 'no_documents', files: fileStatus }, { status: 404 });
  }

  // Same size cap per run as the import, shared by the sources.
  let budget: number = IMPORT_LIMITS.maxChars;
  for (const src of ['upload', 'terms', 'contract'] as DocSource[]) {
    texts[src] = (texts[src] ?? []).map((d) => {
      const text = d.text.slice(0, Math.max(0, budget));
      budget -= text.length;
      return { ...d, text };
    }).filter((d) => d.text.length > 0);
  }

  try {
    const found: Partial<Record<DocSource, Suggestion[]>> = {};
    await Promise.all((['terms', 'contract', 'upload'] as DocSource[]).map(async (src) => {
      if (texts[src]?.length) found[src] = await extractSettings(texts[src]!);
    }));
    const current: Partial<Record<CheckField, unknown>> = {};
    for (const f of CHECK_FIELDS) {
      const { table, column } = CHECK_COLUMNS[f];
      const row = (table === 'companies' ? company.data : settings.data) as Record<string, unknown> | null;
      current[f] = row?.[column] ?? null;
    }
    return NextResponse.json({ rows: compareDocuments(current, found), sources, files: fileStatus });
  } catch (e) {
    console.error('[onboarding-check] failed', (e as Error).message);
    return NextResponse.json({ error: 'failed', files: fileStatus }, { status: 502 });
  }
}
