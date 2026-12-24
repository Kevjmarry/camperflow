// Offer broadcast (migration 143): shared rules for the API route, the composer and the tests.

export const OFFER_MAX_RECIPIENTS = 200;
export const OFFER_SUBJECT_MAX = 150;
export const OFFER_BODY_MAX = 5000;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const isEmail = (v: string | null | undefined): v is string => !!v && EMAIL_RE.test(v.trim());

/** First name for the {name} placeholder; empty when unknown ("[?]" import prefixes removed). */
export const firstName = (full: string | null | undefined): string =>
  (full ?? "").replace(/^(\[\?\]|\?)\s*/, "").trim().split(/\s+/)[0] ?? "";

/** Replaces {name} with the client's first name; "Hi {name}," becomes "Hi," without one. */
export function personalise(text: string, name: string): string {
  if (name) return text.split("{name}").join(name);
  return text.replace(/\s*\{name\}/g, "");
}

export const unsubscribePath = (locale: string, token: string) =>
  `/${locale}/unsubscribe?t=${encodeURIComponent(token)}`;

// Offer e-mail with an image and/or a discount code (217): HTML for mail apps, plus the same
// content as plain text. Every value from staff or clients is escaped.
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

export type OfferCode = { code: string; value: string; until: string | null };
export type OfferMailParts = {
  message: string; companyName: string; footer: string; unsubscribeLabel: string; unsubscribeUrl: string;
  imageUrl: string | null; imageAlt: string; code: OfferCode | null; codeLabel: string; untilLabel: string | null;
};

export function offerText(p: OfferMailParts): string {
  const code = p.code ? `\n\n${p.codeLabel}: ${p.code.code} (${p.code.value})${p.untilLabel ? `\n${p.untilLabel}` : ""}` : "";
  return `${p.message}${code}\n\n--\n${p.companyName}\n\n${p.footer}\n${p.unsubscribeLabel}: ${p.unsubscribeUrl}`;
}

export function offerHtml(p: OfferMailParts): string {
  const paras = p.message.split(/\n{2,}/).map((para) =>
    `<p style="margin:0 0 16px;font-size:16px;line-height:1.55;color:#1a1a1a">${esc(para).replace(/\n/g, "<br>")}</p>`).join("");
  const img = p.imageUrl
    ? `<tr><td><img src="${esc(p.imageUrl)}" alt="${esc(p.imageAlt)}" width="600" style="display:block;width:100%;max-width:600px;height:auto;border:0;border-radius:8px 8px 0 0"></td></tr>`
    : "";
  const code = p.code
    ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 20px;border:2px dashed #c0392b;border-radius:8px;width:100%"><tr><td style="padding:14px 16px;text-align:center;font-family:Arial,sans-serif">`
      + `<div style="font-size:13px;color:#555">${esc(p.codeLabel)}</div>`
      + `<div style="font-size:26px;font-weight:700;letter-spacing:2px;color:#c0392b;margin:4px 0">${esc(p.code.code)}</div>`
      + `<div style="font-size:15px;color:#1a1a1a">${esc(p.code.value)}</div>`
      + (p.untilLabel ? `<div style="font-size:13px;color:#555;margin-top:4px">${esc(p.untilLabel)}</div>` : "")
      + `</td></tr></table>`
    : "";
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>`
    + `<body style="margin:0;padding:0;background:#f4f4f4"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f4"><tr><td align="center" style="padding:16px 8px">`
    + `<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background:#ffffff;border-radius:8px;font-family:Arial,sans-serif">`
    + img
    + `<tr><td style="padding:24px 24px 8px">${paras}${code}<p style="margin:16px 0 0;font-size:15px;color:#1a1a1a">${esc(p.companyName)}</p></td></tr>`
    + `<tr><td style="padding:16px 24px 24px;font-size:12px;line-height:1.5;color:#666">${esc(p.footer)}<br><a href="${esc(p.unsubscribeUrl)}" style="color:#666">${esc(p.unsubscribeLabel)}</a></td></tr>`
    + `</table></td></tr></table></body></html>`;
}

/** Only images from the company's own folder in the offer-images bucket are linked. */
export function offerImageOk(url: string, supabaseUrl: string, companyId: string): boolean {
  const base = `${supabaseUrl.replace(/\/$/, "")}/storage/v1/object/public/offer-images/${companyId}/`;
  return url.length <= 500 && url.startsWith(base) && /^[A-Za-z0-9._-]+$/.test(url.slice(base.length));
}
