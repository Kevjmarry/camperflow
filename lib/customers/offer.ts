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
