// "Start from my contract" (Epic setup item 22): turns the text of a company's own rental contract
// into a CamperFlow contract template draft (lib/contracts/template.ts format). Server-only. The
// manager always checks the draft in the editor (Preview PDF) before publishing it; nothing is
// published here. Same OpenAI setup and dry run as the settings reader (extractSettings.ts).

import { CONTRACT_BOXES, CONTRACT_FIELDS } from '@/lib/contracts/fields'
import { EXTRAS_TABLE, TEMPLATE_MAX, TEMPLATE_MIN, tokenize } from '@/lib/contracts/template'
import { importDryRun } from './extractSettings'

const SIGNATURE_LINE = '| {{signature:staff}} | {{signature:renter}} |'

/** Keeps only building blocks the editor knows; adds the two signature spots when missing. */
export function cleanDraft(raw: string): string {
  const known = new Set<string>([...CONTRACT_FIELDS, EXTRAS_TABLE])
  const boxes = new Set<string>(CONTRACT_BOXES)
  let body = raw.replace(/\r\n?/g, '\n').replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (whole, inner: string) => {
    const tok = tokenize(whole)[0]
    if (!tok) return '______'
    if (tok.kind === 'signature') return whole
    if (tok.kind === 'box') return boxes.has(tok.key) ? whole : '☐'
    if (tok.kind === 'field') {
      if (known.has(tok.key) || /^ask\.[a-z][a-z0-9_]{0,29}$/.test(tok.key)) return whole
      return '______'
    }
    return inner
  })
  body = body.replace(/\n{3,}/g, '\n\n').trim()
  if (!body.includes('{{signature:staff}}') || !body.includes('{{signature:renter}}')) {
    body = body.replace(/\{\{signature:(staff|renter)\}\}/g, '')
    body += `\n\n${SIGNATURE_LINE}`
  }
  if (body.length < TEMPLATE_MIN) body = body.padEnd(TEMPLATE_MIN, ' ')
  return body.slice(0, TEMPLATE_MAX)
}

// Dry run (preview deployments, e2e): a title line and the text as paragraphs, blanks as fields.
function dryRun(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n').map((l) => l.trim())
  const first = lines.find(Boolean) ?? 'Rental contract'
  const rest = lines.slice(lines.indexOf(first) + 1)
    .map((l) => l.replace(/_{4,}|\.{6,}/g, '______'))
    .join('\n')
  return `# ${first}\n\n## {{company.name}}\n{{company.address}}\n\n${rest}\n\n${SIGNATURE_LINE}`
}

export async function contractDraft(text: string): Promise<string> {
  if (importDryRun()) return cleanDraft(dryRun(text))
  const apiKey = process.env.OPENAI_API_KEY
  if (!apiKey) throw new Error('OPENAI_API_KEY is not configured')

  const prompt = `You turn a camper van rental company's own rental contract into a template for CamperFlow. Keep the company's wording and language exactly; only change the layout markers and replace the blanks that are filled in per booking.

Template format, one block per line:
- "# Title" (once, at the top), "## Heading" for section headings
- "| a | b |" table rows (consecutive rows form one table)
- an empty line for a small gap; any other line is a paragraph
Inside text, blanks become fields in double braces. Use ONLY these fields:
${CONTRACT_FIELDS.map((f) => `{{${f}}}`).join(' ')}
Tick boxes: {{box:vehicle.gps}} {{box:renter.is_company}}.
A list of booked extras: {{extras.table}} alone on its own line.
A blank that is not in the list: a question staff answer at handover, {{ask.short_name}} (lowercase letters, digits, underscore).
The signature areas, exactly once each, at the end: | {{signature:staff}} | {{signature:renter}} |

Rules:
1. Return ONLY a JSON object: {"template": "..."}.
2. Do not translate, shorten or add legal text. Do not invent clauses.
3. Replace dotted or underlined blanks (….., ______) and example values (names, dates, plates, prices of a specific booking) with the matching field.

Contract:
${text.slice(0, 60_000)}`

  const response = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'gpt-4o-mini',
      temperature: 0,
      response_format: { type: 'json_object' },
      messages: [{ role: 'user', content: prompt }],
    }),
  })
  if (!response.ok) throw new Error(`OpenAI ${response.status}`)
  const data = await response.json()
  const content = data?.choices?.[0]?.message?.content
  const template = typeof content === 'string' ? (JSON.parse(content) as { template?: unknown }).template : null
  if (typeof template !== 'string' || template.trim().length < 20) throw new Error('OpenAI returned no template')
  return cleanDraft(template)
}
