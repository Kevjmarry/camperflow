// Short-text translation for staff-entered, guest-facing names and descriptions (extras,
// fees, packages, categories). Server-only. Uses the same OpenAI setup as the guest-content
// translation (lib/translateGuestContent.ts, OPENAI_API_KEY, gpt-4o-mini).
//
// Preview deployments (VERCEL_ENV=preview) and TRANSLATE_DRY_RUN=1 never call OpenAI: they
// answer "[de] text", so e2e runs exercise the same code without cost.

export const TRANSLATE_LOCALES = ['en', 'de', 'sk', 'pl', 'cs'] as const;
export type TranslateLocale = (typeof TRANSLATE_LOCALES)[number];

const LANG_NAMES: Record<TranslateLocale, string> = {
  en: 'English', de: 'German', sk: 'Slovak', pl: 'Polish', cs: 'Czech',
};

export const TRANSLATE_LIMITS = { maxTexts: 40, maxChars: 2000, maxTotal: 8000 } as const;

export function translateDryRun(): boolean {
  return process.env.TRANSLATE_DRY_RUN === '1' || process.env.VERCEL_ENV === 'preview';
}

export function translateConfigured(): boolean {
  return translateDryRun() || !!process.env.OPENAI_API_KEY;
}

/** Translates every text into every target language. Result: target → texts in the same order. */
export async function translateTexts(
  texts: string[], source: TranslateLocale, targets: TranslateLocale[],
): Promise<Record<string, string[]>> {
  const wanted = targets.filter((l) => l !== source);
  if (texts.length === 0 || wanted.length === 0) return {};

  if (translateDryRun()) {
    return Object.fromEntries(wanted.map((l) => [l, texts.map((s) => (s.trim() === '' ? '' : `[${l}] ${s}`))]));
  }

  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new Error('OPENAI_API_KEY is not configured');

  const prompt = `You translate short texts for a camper van rental company: names and descriptions of extras, fees and packages that guests see when booking.
Translate each text from ${LANG_NAMES[source]} into: ${wanted.map((l) => `${LANG_NAMES[l]} ("${l}")`).join(', ')}.

Rules:
1. Return ONLY a JSON object whose keys are exactly ${wanted.map((l) => `"${l}"`).join(', ')}; each value is an array with exactly ${texts.length} strings, in the same order as the input.
2. Keep it short and natural, as on a price list. Keep brand and product names (e.g. Starlink, VIP) unchanged.
3. Keep numbers, prices, units, URLs and line breaks exactly as they are.
4. An empty input string stays empty.
5. Keep words in curly braces, e.g. {customer_name}, exactly as they are (they are filled in later).

Input texts (JSON array):
${JSON.stringify(texts)}`;

  const response = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model: 'gpt-4o-mini',
      messages: [{ role: 'user', content: prompt }],
      temperature: 0.1,
      response_format: { type: 'json_object' },
    }),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`OpenAI API error ${response.status}: ${text.slice(0, 200)}`);
  }
  const data = await response.json() as { choices?: Array<{ message?: { content?: string } }> };
  const raw = data?.choices?.[0]?.message?.content;
  if (!raw) throw new Error('Empty response from OpenAI');

  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw new Error('OpenAI returned invalid JSON'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Unexpected translation result');

  const out: Record<string, string[]> = {};
  for (const l of wanted) {
    const arr = (parsed as Record<string, unknown>)[l];
    if (!Array.isArray(arr) || arr.length !== texts.length || arr.some((x) => typeof x !== 'string')) {
      throw new Error(`Translation for "${l}" has the wrong shape`);
    }
    out[l] = (arr as string[]).map((s, i) => (texts[i].trim() === '' ? '' : s.trim().slice(0, TRANSLATE_LIMITS.maxChars)));
  }
  return out;
}
