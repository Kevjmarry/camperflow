import { createHash } from 'crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { DEMO_COMPANY_ID, ALPINE_B_DEMO_ID } from './demo-guard';

// T&C (migration 105). Once a company has published terms, every booking request must accept
// the current version. The demo company keeps a published English test version, so specs that
// send requests call demoTermsId() and pass the id as p_terms_document_id.
// Two tiny fixture PDFs: terms-acceptance.spec.ts publishes the one that is not current at most
// once a day (otherwise it reuses the latest retired version as the "outdated" one), so the
// version list doesn't grow with every CI run.

export const TERMS_FIXTURES = ['A', 'B'].map((tag) => {
  const pdf = Buffer.from(`%PDF-1.4\n% CamperFlow e2e terms fixture ${tag}\n%%EOF\n`, 'latin1');
  const sha = createHash('sha256').update(pdf).digest('hex');
  return { tag, pdf, sha, path: `${DEMO_COMPANY_ID}/terms/en/${sha}.pdf` };
});

export type CurrentTerms = { id: string; sha256: string; version: number; published_at: string };

export async function currentDemoTerms(db: SupabaseClient): Promise<CurrentTerms | null> {
  const { data, error } = await db
    .from('legal_documents')
    .select('id, sha256, version, published_at')
    .eq('company_id', DEMO_COMPANY_ID)
    .eq('kind', 'terms')
    .eq('locale', 'en')
    .is('retired_at', null)
    .maybeSingle();
  if (error) throw error;
  return data as CurrentTerms | null;
}

/** Uploads (if needed) and publishes a fixture as the demo company's English terms. */
export async function publishFixture(db: SupabaseClient, fixture = TERMS_FIXTURES[0]): Promise<string> {
  const up = await db.storage.from('legal-documents').upload(fixture.path, fixture.pdf, { contentType: 'application/pdf' });
  if (up.error && !/exists|duplicate/i.test(up.error.message)) throw up.error;
  const { data, error } = await db.rpc('publish_terms_version', {
    p_locale: 'en', p_title: `E2E test terms ${fixture.tag}`, p_storage_path: fixture.path, p_sha256: fixture.sha,
  });
  if (error) throw error;
  return (data as { id: string }).id;
}

/** The id to pass as p_terms_document_id: the current English demo terms. A test fixture is published
 *  only in Demo B; Alpine keeps its sample terms (scripts/demo/publish-alpine-docs.mjs). */
export async function demoTermsId(db: SupabaseClient): Promise<string> {
  const current = await currentDemoTerms(db);
  if (current) return current.id;
  if (DEMO_COMPANY_ID !== ALPINE_B_DEMO_ID) {
    throw new Error('The Alpine demo has no current English terms: run node scripts/demo/publish-alpine-docs.mjs');
  }
  return publishFixture(db);
}

/** The most recently retired English demo terms version, if any. */
export async function latestRetiredDemoTerms(db: SupabaseClient): Promise<string | null> {
  const { data, error } = await db
    .from('legal_documents')
    .select('id')
    .eq('company_id', DEMO_COMPANY_ID)
    .eq('kind', 'terms')
    .eq('locale', 'en')
    .not('retired_at', 'is', null)
    .order('retired_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return (data?.id as string | undefined) ?? null;
}
