// Uploads the Alpine demo's sample photos (one-off, re-runnable; existing files are kept):
// - the Laika Ecovip 690 photo (Kevin's, number plate blurred) and the other five vans' photos into vehicle-photos,
// - neutral "SAMPLE ID" cards for the two finished trips whose ID photos the nightly retention job
//   deleted (it now runs on the demo date, so they stay), in the private checklist-id-documents bucket.
// Signs in as the e2e staff login from .env.local / .env.e2e.local (anon key + password, no
// service-role key) and refuses to run unless that login belongs to the Alpine demo company.
//
//   node scripts/demo/upload-sample-photos.mjs
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import sharp from 'sharp';
import { createClient } from '@supabase/supabase-js';

const ALPINE = 'aa8c5a35-8c06-4dee-8c13-7b3523f549d2';
const LAIKA_ID = '0c8ce1c8-7aa7-4a99-9a3b-bdac7aef8c38';
export const LAIKA_PHOTO_PATH = `${LAIKA_ID}/laika-ecovip-690.jpg`;
// The other five vans: AI-made stock pictures (no logos, blank plates), Kevin 2026-12-28.
export const VAN_PHOTOS = [
  { id: '72a6df17-9c4c-426e-a377-08825071d1b7', file: 'sunlight-t-68.jpg' },
  { id: '56d44ea9-1ead-47c7-ba59-a0e7becd2a1d', file: 'carthago-chic-c-line.jpg' },
  { id: '89163a50-b5d3-40ae-85a2-bc52808a7afc', file: 'rimor-seal-695.jpg' },
  { id: '904844f6-77ad-40a3-b47d-101641a10272', file: 'giottiline-395.jpg' },
  { id: '638c58e8-3656-492a-9cbd-b5ed425c6d35', file: 'etrusco-cv-600.jpg' },
];
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');

const ID_CARDS = [
  { name: 'Martin Schneider', path: `${ALPINE}/e81ad1fa-7a9e-4a63-9aaa-40015ea0cce3_Schneider/pickup/id/1780217516787_tpg4pz3.jpg` },
  { name: 'Jan Novotny', path: `${ALPINE}/689a39da-493c-4f6a-b39b-769bd7f903c1_Novotny/pickup/id/1780217277529_z5oivdr.jpg` },
];

/** A plain ID-card-like picture with SAMPLE written across it. */
function idCard(name) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1012" height="638">
  <rect width="1012" height="638" rx="36" fill="#e8eef5"/>
  <rect x="0" y="0" width="1012" height="110" rx="36" fill="#3b5b85"/><rect x="0" y="70" width="1012" height="40" fill="#3b5b85"/>
  <text x="48" y="72" font-family="Arial, Helvetica, sans-serif" font-size="40" font-weight="700" fill="#fff">IDENTITY CARD · DEMO</text>
  <rect x="48" y="150" width="250" height="320" rx="16" fill="#c9d3df"/>
  <circle cx="173" cy="260" r="62" fill="#a7b4c4"/><rect x="88" y="340" width="170" height="110" rx="55" fill="#a7b4c4"/>
  <text x="340" y="190" font-family="Arial, Helvetica, sans-serif" font-size="26" fill="#5a6b80">Name</text>
  <text x="340" y="232" font-family="Arial, Helvetica, sans-serif" font-size="40" font-weight="700" fill="#1d2b3a">${name}</text>
  <text x="340" y="300" font-family="Arial, Helvetica, sans-serif" font-size="26" fill="#5a6b80">Document no.</text>
  <text x="340" y="340" font-family="Arial, Helvetica, sans-serif" font-size="34" fill="#1d2b3a">DEMO 000000</text>
  <text x="340" y="408" font-family="Arial, Helvetica, sans-serif" font-size="26" fill="#5a6b80">Valid until</text>
  <text x="340" y="448" font-family="Arial, Helvetica, sans-serif" font-size="34" fill="#1d2b3a">01.01.2030</text>
  <text x="506" y="590" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="30" fill="#5a6b80">Sample image for the CamperFlow demo - not a real document</text>
  <text x="506" y="400" text-anchor="middle" transform="rotate(-18 506 400)" font-family="Arial, Helvetica, sans-serif" font-size="150" font-weight="700" fill="#c0392b" fill-opacity="0.28">SAMPLE</text>
</svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 82 }).toBuffer();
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

async function upload(db, bucket, objectPath, body) {
  const { error } = await db.storage.from(bucket).upload(objectPath, body, { contentType: 'image/jpeg' });
  if (error && !/exists|duplicate/i.test(error.message)) throw new Error(`${bucket}/${objectPath}: ${error.message}`);
  console.log(error ? 'kept    ' : 'uploaded', `${bucket}/${objectPath}`);
}

const env = loadEnv();
const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, { auth: { persistSession: false } });
const { data: auth, error: authErr } = await db.auth.signInWithPassword({ email: env.E2E_STAFF_EMAIL, password: env.E2E_STAFF_PASSWORD });
if (authErr) throw authErr;
const { data: me, error: meErr } = await db.from('staff_profiles').select('company_id').eq('auth_user_id', auth.user.id).single();
if (meErr) throw meErr;
if (me.company_id !== ALPINE) throw new Error(`refusing: the login belongs to ${me.company_id}, not the Alpine demo company`);

await upload(db, 'vehicle-photos', LAIKA_PHOTO_PATH, fs.readFileSync(path.join(here, 'assets', 'laika-ecovip-690.jpg')));
for (const v of VAN_PHOTOS) await upload(db, 'vehicle-photos', `${v.id}/${v.file}`, fs.readFileSync(path.join(here, 'assets', v.file)));
for (const card of ID_CARDS) await upload(db, 'checklist-id-documents', card.path, await idCard(card.name));
