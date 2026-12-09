// Publishes the Alpine demo company's sample T&C (as a PDF) and contract templates (individual + company).
// One-off, re-runnable: the same text again comes back "unchanged" (fixed PDF dates, no font subsetting).
// Signs in as the e2e staff login from .env.local / .env.e2e.local (anon key + password, no service-role
// key) and refuses to run unless that login belongs to the Alpine demo company.
//
//   node scripts/demo/publish-alpine-docs.mjs            (publish)
//   node scripts/demo/publish-alpine-docs.mjs --dry-run  (only build the PDF and print its SHA-256)
//
// The texts are Kevin's own rental documents with the company identity swapped for made-up Alpine details.
import fs from 'fs';
import path from 'path';
import { createHash } from 'crypto';
import { fileURLToPath } from 'url';
import { PDFDocument, rgb } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { createClient } from '@supabase/supabase-js';

const ALPINE = 'aa8c5a35-8c06-4dee-8c13-7b3523f549d2';
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const dryRun = process.argv.includes('--dry-run');

const TERMS = fs.readFileSync(path.join(here, 'alpine-terms.en.md'), 'utf8').replace(/\r\n/g, '\n');
const CONTRACT = fs.readFileSync(path.join(here, 'alpine-contract.en.md'), 'utf8').replace(/\r\n/g, '\n');

async function termsPdf(text) {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const fixed = new Date('2026-03-01T09:00:00Z');
  doc.setTitle('Alpine Campers - General terms and conditions (sample)');
  doc.setAuthor('Alpine Campers (CamperFlow demo)');
  doc.setProducer('CamperFlow');
  doc.setCreator('CamperFlow');
  doc.setCreationDate(fixed);
  doc.setModificationDate(fixed);
  const regular = await doc.embedFont(fs.readFileSync(path.join(root, 'public/fonts/NotoSans-Regular.ttf')), { subset: false });
  const bold = await doc.embedFont(fs.readFileSync(path.join(root, 'public/fonts/NotoSans-Bold.ttf')), { subset: false });

  const W = 595.28, H = 841.89, M = 56, maxW = W - 2 * M;
  let page = doc.addPage([W, H]);
  let y = H - M;
  const newPage = () => { page = doc.addPage([W, H]); y = H - M; };

  const wrap = (str, font, size) => {
    const lines = [];
    let line = '';
    for (const word of str.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(next, size) <= maxW) line = next;
      else { if (line) lines.push(line); line = word; }
    }
    if (line) lines.push(line);
    return lines;
  };
  const block = (str, font, size, gapBefore, color = rgb(0, 0, 0)) => {
    y -= gapBefore;
    for (const l of wrap(str, font, size)) {
      if (y - size < M) newPage();
      y -= size * 1.35;
      page.drawText(l, { x: M, y, size, font, color });
    }
  };

  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('## ')) block(line.slice(3), bold, 11.5, 12);
    else if (line.startsWith('# ')) block(line.slice(2), bold, 15, 0);
    else if (line.startsWith('> ')) block(line.slice(2), bold, 9.5, 6, rgb(0.7, 0.1, 0.1));
    else block(line, regular, 9.5, 4);
  }
  const pages = doc.getPages();
  pages.forEach((p, i) => p.drawText(`Alpine Campers - sample terms (CamperFlow demo) - page ${i + 1} of ${pages.length}`,
    { x: M, y: 30, size: 8, font: regular, color: rgb(0.45, 0.45, 0.45) }));
  return Buffer.from(await doc.save({ useObjectStreams: false }));
}

function loadEnv() {
  const env = {};
  for (const f of ['.env.local', '.env.e2e.local']) {
    const p = path.join(root, f);
    if (!fs.existsSync(p)) continue;
    for (const l of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
      const m = l.match(/^([A-Z0-9_]+)=(.*)$/);
      if (m) env[m[1]] = m[2].replace(/^"|"$/g, '');
    }
  }
  return env;
}

const pdf = await termsPdf(TERMS);
const sha = createHash('sha256').update(pdf).digest('hex');
console.log(`terms PDF: ${pdf.length} bytes, sha256 ${sha}`);
if (dryRun) {
  fs.writeFileSync(path.join(process.env.TEMP || '.', 'alpine-terms-preview.pdf'), pdf);
  process.exit(0);
}

const env = loadEnv();
const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, { auth: { persistSession: false } });
const { data: auth, error: authErr } = await db.auth.signInWithPassword({ email: env.E2E_STAFF_EMAIL, password: env.E2E_STAFF_PASSWORD });
if (authErr) throw authErr;
const { data: me, error: meErr } = await db.from('staff_profiles').select('company_id').eq('auth_user_id', auth.user.id).single();
if (meErr) throw meErr;
if (me.company_id !== ALPINE) throw new Error(`refusing: the login belongs to ${me.company_id}, not the Alpine demo company`);

const storagePath = `${ALPINE}/terms/en/${sha}.pdf`;
const up = await db.storage.from('legal-documents').upload(storagePath, pdf, { contentType: 'application/pdf' });
if (up.error && !/exists|duplicate/i.test(up.error.message)) throw up.error;
const terms = await db.rpc('publish_terms_version', {
  p_locale: 'en', p_title: 'General terms and conditions (sample)', p_storage_path: storagePath, p_sha256: sha,
});
if (terms.error) throw terms.error;
console.log('terms:', JSON.stringify(terms.data));

for (const variant of ['individual', 'company']) {
  const res = await db.rpc('publish_contract_template', {
    p_variant: variant, p_locale: 'en', p_title: 'Camper van rental contract (sample)', p_body: CONTRACT,
  });
  if (res.error) throw res.error;
  console.log(`contract ${variant}:`, JSON.stringify(res.data));
}
