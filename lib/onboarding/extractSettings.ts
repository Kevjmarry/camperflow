// Setup suggestions from a company's own documents (T&Cs, rental contract). Server-only.
// Uses the same OpenAI setup as translation (OPENAI_API_KEY, gpt-4o-mini). The model may only
// answer for the fields below, and every answer must quote the sentence it came from; answers
// whose quote is not in the documents, or whose value fails the field's check, are dropped.
// Nothing is saved here: the manager reviews and saves on the client.
//
// Preview deployments (VERCEL_ENV=preview) and IMPORT_DRY_RUN=1 never call OpenAI: a small
// pattern reader answers instead, so e2e runs exercise the same checks without cost.

export type ImportField =
  | 'company_name' | 'address' | 'email' | 'registration_id' | 'vat_id'
  | 'pickup_time' | 'dropoff_time' | 'final_payment_due_days' | 'price_unit'
  | 'driver_min_age' | 'driver_max_age' | 'driver_min_licence_years'
  | 'mileage_km_per_day' | 'mileage_extra_km_price'
  | 'note_deposit' | 'note_mileage' | 'note_fuel' | 'note_cancellation' | 'note_pets_smoking';

type Kind = 'text' | 'email' | 'time' | 'int' | 'decimal' | 'choice';
export const IMPORT_FIELDS: Record<ImportField, { kind: Kind; max?: number; min?: number; choices?: readonly string[]; describe: string }> = {
  company_name:             { kind: 'text', max: 200, describe: "the rental company's legal or trading name" },
  address:                  { kind: 'text', max: 300, describe: "the company's postal address" },
  email:                    { kind: 'email', describe: "the company's contact email" },
  registration_id:          { kind: 'text', max: 50, describe: 'company registration number (e.g. IČO, Handelsregister, KRS)' },
  vat_id:                   { kind: 'text', max: 50, describe: 'VAT ID (e.g. DIČ / IČ DPH, USt-IdNr.)' },
  pickup_time:              { kind: 'time', describe: 'usual vehicle pickup time, 24h HH:MM (3 pm = "15:00")' },
  dropoff_time:             { kind: 'time', describe: 'usual vehicle return time, 24h HH:MM (10 am = "10:00")' },
  price_unit:               { kind: 'choice', choices: ['night', 'day'], describe: 'whether the rental price is charged per night ("night") or per day ("day", pickup and return day both count)' },
  final_payment_due_days:   { kind: 'int', min: 0, max: 365, describe: 'how many days before pickup the remaining balance must be paid' },
  driver_min_age:           { kind: 'int', min: 16, max: 99, describe: 'minimum driver age in years' },
  driver_max_age:           { kind: 'int', min: 16, max: 120, describe: 'maximum driver age in years' },
  driver_min_licence_years: { kind: 'int', min: 0, max: 80, describe: 'minimum years the driver must have held a licence' },
  // Migration 192: kilometres become real settings (they were a note only).
  mileage_km_per_day:       { kind: 'int', min: 1, max: 5000, describe: 'kilometres included per rental day (e.g. "300 km per day" = 300; a weekly or total limit is not a daily one: leave it out); leave out when mileage is unlimited' },
  mileage_extra_km_price:   { kind: 'decimal', min: 0, max: 1000, describe: 'price per extra kilometre above the included ones, as a number in the price currency (e.g. "0,30 € / km" = 0.3)' },
  note_deposit:             { kind: 'text', max: 300, describe: 'security deposit: amount and how/when it is paid and returned' },
  note_mileage:             { kind: 'text', max: 300, describe: 'included kilometres/miles and the price of extra ones' },
  note_fuel:                { kind: 'text', max: 300, describe: 'fuel policy (e.g. full to full) and refuelling charges' },
  note_cancellation:        { kind: 'text', max: 300, describe: 'cancellation fees and deadlines' },
  note_pets_smoking:        { kind: 'text', max: 300, describe: 'rules on pets and smoking' },
};
export const IMPORT_FIELD_KEYS = Object.keys(IMPORT_FIELDS) as ImportField[];

export interface Suggestion {
  field: ImportField; value: string | number; quote: string; file: string
  /** "Set up from your website": the website says something else (the documents win). */
  alt?: { value: string | number; quote: string; file: string }
}

/** Same value for this field, ignoring format (times HH:MM, ids without spaces, text squashed). */
export function sameValue(field: ImportField, a: unknown, b: unknown): boolean {
  const norm = (v: unknown) => {
    if (v === null || v === undefined || String(v).trim() === '') return ''
    const s = String(v).trim()
    const kind = IMPORT_FIELDS[field].kind
    if (kind === 'time') { const m = s.match(/^(\d{1,2})[:.](\d{2})/); return m ? `${m[1].padStart(2, '0')}:${m[2]}` : s }
    if (kind === 'int' || kind === 'decimal') return String(Number(s.replace(',', '.')))
    if (field === 'registration_id' || field === 'vat_id') return s.replace(/[\s.-]/g, '').toUpperCase()
    return s.toLowerCase().replace(/[.,;:]/g, ' ').replace(/\s+/g, ' ').trim()
  }
  return norm(a) !== '' && norm(a) === norm(b)
}

/**
 * Documents (T&Cs, contract) and the website read separately: the documents win, the website
 * fills what they don't say, and a website value that differs is kept as `alt` for the manager.
 */
export function mergeSources(fromDocs: Suggestion[], fromSite: Suggestion[]): Suggestion[] {
  const out = fromDocs.map((d) => {
    const w = fromSite.find((x) => x.field === d.field)
    return w && !d.field.startsWith('note_') && !sameValue(d.field, d.value, w.value)
      ? { ...d, alt: { value: w.value, quote: w.quote, file: w.file } } : d
  })
  for (const w of fromSite) if (!out.some((d) => d.field === w.field)) out.push(w)
  return out
}

export function importDryRun(): boolean {
  return process.env.IMPORT_DRY_RUN === '1' || process.env.VERCEL_ENV === 'preview';
}
export function importConfigured(): boolean {
  return importDryRun() || !!process.env.OPENAI_API_KEY;
}

const squash = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();

/** The field's check; returns the clean value or null. */
export function cleanValue(field: ImportField, raw: unknown): string | number | null {
  const f = IMPORT_FIELDS[field];
  if (f.kind === 'choice') {
    const s = String(raw ?? '').trim().toLowerCase()
    return f.choices?.includes(s) ? s : null
  }
  if (f.kind === 'decimal') {
    const n = typeof raw === 'number' ? raw : Number(String(raw ?? '').trim().replace(',', '.'));
    return Number.isFinite(n) && n >= (f.min ?? 0) && n <= (f.max ?? 9999) ? Math.round(n * 100) / 100 : null;
  }
  if (f.kind === 'int') {
    const n = typeof raw === 'number' ? raw : Number(String(raw ?? '').trim());
    return Number.isInteger(n) && n >= (f.min ?? 0) && n <= (f.max ?? 9999) ? n : null;
  }
  const s = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!s) return null;
  if (f.kind === 'time') {
    const m = s.match(/^(\d{1,2})[:.](\d{2})$/);
    if (!m) return null;
    const h = Number(m[1]), min = Number(m[2]);
    return h <= 23 && min <= 59 ? `${String(h).padStart(2, '0')}:${m[2]}` : null;
  }
  if (f.kind === 'email') return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) && s.length <= 200 ? s : null;
  return s.length <= (f.max ?? 300) ? s : null;
}

/** Keeps one checked answer per field, only when its quote appears in that file's text. */
export function checkSuggestions(raw: unknown, docs: { name: string; text: string }[]): Suggestion[] {
  const list = Array.isArray((raw as { suggestions?: unknown })?.suggestions) ? (raw as { suggestions: unknown[] }).suggestions : [];
  const out = new Map<ImportField, Suggestion>();
  for (const item of list) {
    const { field, value, quote } = (item ?? {}) as { field?: unknown; value?: unknown; quote?: unknown };
    if (typeof field !== 'string' || !(field in IMPORT_FIELDS) || out.has(field as ImportField)) continue;
    if (typeof quote !== 'string' || quote.trim().length < 3 || quote.length > 500) continue;
    const doc = docs.find((d) => squash(d.text).includes(squash(quote)));
    if (!doc) continue; // made up, or not from these documents
    const clean = cleanValue(field as ImportField, value);
    if (clean === null) continue;
    out.set(field as ImportField, { field: field as ImportField, value: clean, quote: quote.replace(/\s+/g, ' ').trim(), file: doc.name });
  }
  return IMPORT_FIELD_KEYS.filter((k) => out.has(k)).map((k) => out.get(k)!);
}

// Dry run: a few plain patterns, enough for the e2e documents.
function dryRun(docs: { name: string; text: string }[]): unknown {
  const patterns: [ImportField, RegExp][] = [
    ['driver_min_age', /[^.\n]*minimum (?:driver )?age[^.\n]*?(\d{2})[^.\n]*/i],
    ['driver_min_licence_years', /[^.\n]*licen[cs]e for at least (\d{1,2}) years?[^.\n]*/i],
    ['pickup_time', /[^.\n]*pick-?up (?:is )?from (\d{1,2}[:.]\d{2})[^.\n]*/i],
    ['dropoff_time', /[^.\n]*return (?:is )?by (\d{1,2}[:.]\d{2})[^.\n]*/i],
    ['email', /[^\n]*?([^\s@]+@[^\s@]+\.[a-z]{2,})[^\n]*/i],
    ['note_deposit', /[^.\n]*deposit[^.\n]*/i],
    ['mileage_km_per_day', /[^.\n]*?(\d{2,4}) ?km (?:per|a|\/) ?day[^.\n]*/i],
    ['price_unit', /[^.\n]*price[^.\n]*per (day|night)[^.\n]*/i],
  ];
  const suggestions = [];
  for (const [field, re] of patterns) {
    for (const d of docs) {
      const m = d.text.match(re);
      if (m) { suggestions.push({ field, value: m[1] ?? m[0].trim(), quote: m[0].trim() }); break; }
    }
  }
  return { suggestions };
}

export async function extractSettings(docs: { name: string; text: string }[]): Promise<Suggestion[]> {
  if (docs.length === 0) return [];
  if (importDryRun()) return checkSuggestions(dryRun(docs), docs);

  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new Error('OPENAI_API_KEY is not configured');

  const fields = IMPORT_FIELD_KEYS.map((k) => `- "${k}": ${IMPORT_FIELDS[k].describe}`).join('\n');
  const prompt = `You read a camper van rental company's own documents (terms and conditions, rental contract, or the text of its website) to pre-fill its settings. The documents can be in any language.

Find values for these fields only:
${fields}

Rules:
1. Return ONLY a JSON object: {"suggestions": [{"field": "...", "value": ..., "quote": "..."}]}.
2. Include a field only if the documents state it clearly. Never guess or calculate. If unsure, leave it out.
3. "quote" is the exact sentence or line the value comes from, copied character for character from the document (no translation, no changes).
4. Integers and prices as numbers; times as "HH:MM" (24h). Convert 12-hour times exactly: "3 pm", "3 p.m." or "15 h" is "15:00"; "10 am" is "10:00". A bare hour like "from 3" without am/pm or 24h context is not clear: leave the field out rather than guess. Never return a night-time hour (00:00-06:59) unless the document says so explicitly. Fields starting with "note_" are a one-sentence summary in the document's language, at most 300 characters.
5. At most one entry per field.

Documents:
${docs.map((d) => `=== ${d.name} ===\n${d.text}`).join('\n\n')}`;

  const response = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'gpt-4o-mini',
      temperature: 0,
      response_format: { type: 'json_object' },
      messages: [{ role: 'user', content: prompt }],
    }),
  });
  if (!response.ok) throw new Error(`OpenAI ${response.status}`);
  const data = await response.json();
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== 'string') throw new Error('OpenAI returned no content');
  return checkSuggestions(JSON.parse(content), docs);
}
