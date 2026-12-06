// Text from uploaded setup documents (T&Cs, rental contract). Server-only. Files are read in
// memory and discarded; nothing is stored.

export const IMPORT_LIMITS = { maxFiles: 3, maxBytes: 5 * 1024 * 1024, maxChars: 60_000 } as const;

export type ExtractResult = { name: string; text: string } | { name: string; error: 'unsupported' | 'unreadable' };

const lower = (s: string) => s.toLowerCase();

export async function extractText(name: string, bytes: Uint8Array): Promise<ExtractResult> {
  const n = lower(name);
  try {
    if (n.endsWith('.pdf')) {
      const { extractText: pdfText, getDocumentProxy } = await import('unpdf');
      const pdf = await getDocumentProxy(bytes);
      const { text } = await pdfText(pdf, { mergePages: true });
      const t = (Array.isArray(text) ? text.join('\n') : text).trim();
      return t.length >= 20 ? { name, text: t } : { name, error: 'unreadable' }; // scanned PDF without text
    }
    if (n.endsWith('.docx')) {
      const mammoth = await import('mammoth');
      const { value } = await mammoth.extractRawText({ buffer: Buffer.from(bytes) });
      const t = value.trim();
      return t ? { name, text: t } : { name, error: 'unreadable' };
    }
    if (n.endsWith('.txt') || n.endsWith('.md')) {
      const t = new TextDecoder('utf-8').decode(bytes).trim();
      return t ? { name, text: t } : { name, error: 'unreadable' };
    }
    return { name, error: 'unsupported' };
  } catch {
    return { name, error: 'unreadable' };
  }
}
