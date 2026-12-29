"use client";

import { useEffect, useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { OFFER_BODY_MAX, OFFER_MAX_RECIPIENTS, OFFER_SUBJECT_MAX } from "@/lib/customers/offer";
import { createClient } from "@/lib/supabase/client";
import { useTheme } from "@/contexts/ThemeContext";
import { activeLocales } from "@/i18n";
import { hint } from '@/lib/ui/hint'

// Offer broadcast (migration 143): write one offer for the ticked clients, check who gets it,
// then send. Each client gets their own email ({name} becomes their first name) with an
// unsubscribe link; clients who unsubscribed or have no email are skipped.
// 217: the e-mail's language (default: the company's first guest language), an optional image
// (resized to 1200 px wide in the browser, stored in the company's offer-images folder) and an
// optional discount code (one of the company's active codes, shown as a box in the e-mail).

type CodeOption = { id: string; name: string; code: string; value_type: string; value: number; valid_to: string | null };
const LANG_NAMES: Record<string, string> = { en: "English", sk: "Slovenčina", cs: "Čeština", pl: "Polski", de: "Deutsch" };

// Max 1200 px wide JPEG (PNG kept for small transparent pictures).
async function resizeImage(file: File): Promise<Blob> {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, 1200 / bmp.width);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("blob"))), "image/jpeg", 0.85));
}

type Counts = { recipients: number; noEmail: number; optedOut: number };
type Props = { customerIds: string[]; returningPercent: number | null; onClose: (sent: boolean) => void };

export default function OfferComposer({ customerIds, returningPercent, onClose }: Props) {
  const t = useTranslations("staffCustomers.offer");
  const tHint = useTranslations('hints');
  const locale = useLocale();
  const [subject, setSubject] = useState(() => t("defaultSubject"));
  const [message, setMessage] = useState(() =>
    returningPercent != null ? t("defaultMessageDiscount", { percent: returningPercent }) : t("defaultMessage"));
  const [counts, setCounts] = useState<Counts | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<{ sent: number; failed: number } | null>(null);
  const tooMany = customerIds.length > OFFER_MAX_RECIPIENTS;
  const { company } = useTheme();
  const companyId = company?.id ?? null;
  const supabase = useMemo(() => createClient(), []);
  const [langs, setLangs] = useState<string[]>([...activeLocales]);
  const [lang, setLang] = useState<string>(locale);
  const [codes, setCodes] = useState<CodeOption[]>([]);
  const [discountId, setDiscountId] = useState("");
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [imageBusy, setImageBusy] = useState(false);

  useEffect(() => {
    if (!companyId) return;
    let cancelled = false;
    Promise.all([
      supabase.from("company_settings").select("guest_languages_order").eq("id", companyId).maybeSingle(),
      supabase.from("discounts").select("id, name, code, value_type, value, valid_to")
        .eq("company_id", companyId).eq("kind", "code").eq("active", true).order("created_at"),
    ]).then(([{ data: st }, { data: ds }]) => {
      if (cancelled) return;
      const order = ((st as { guest_languages_order?: string[] | null } | null)?.guest_languages_order ?? [])
        .filter((l) => (activeLocales as readonly string[]).includes(l));
      if (order.length) { setLangs(order); setLang(order[0]); }
      const today = new Date().toLocaleDateString("en-CA");
      setCodes(((ds ?? []) as CodeOption[]).filter((d) => d.code && (!d.valid_to || d.valid_to >= today)));
    });
    return () => { cancelled = true; };
  }, [supabase, companyId]);

  const pickImage = async (file: File | undefined) => {
    if (!file || !companyId) return;
    setImageBusy(true); setError("");
    try {
      const blob = await resizeImage(file);
      const path = `${companyId}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.jpg`;
      const { error: upErr } = await supabase.storage.from("offer-images").upload(path, blob, { contentType: "image/jpeg" });
      if (upErr) throw upErr;
      setImageUrl(supabase.storage.from("offer-images").getPublicUrl(path).data.publicUrl);
      setCounts(null);
    } catch {
      setError(t("imageError"));
    } finally {
      setImageBusy(false);
    }
  };

  const call = async (preview: boolean) => {
    setBusy(true); setError("");
    try {
      const res = await fetch("/api/staff/customers/offer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ customerIds, subject, message, locale: lang, preview, imageUrl, discountId: discountId || null }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const code = typeof data.error === "string" ? data.error : "";
        setError(["daily_limit", "too_many", "no_recipients", "forbidden", "invalid"].includes(code) ? t(`error.${code}`) : t("error.failed"));
        return;
      }
      if (preview) setCounts(data as Counts);
      else setResult({ sent: data.sent ?? 0, failed: data.failed ?? 0 });
    } catch {
      setError(t("error.failed"));
    } finally {
      setBusy(false);
    }
  };

  const label: React.CSSProperties = { display: "block", fontSize: "13px", fontWeight: 600, marginBottom: 4 };

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="offer-title" data-testid="offer-composer"
      style={{ position: "fixed", inset: 0, zIndex: 1000, background: "rgb(0 0 0 / 0.45)", display: "flex", alignItems: "center", justifyContent: "center", padding: "var(--space-4)" }}>
      <div className="surface" style={{ width: "100%", maxWidth: 560, maxHeight: "100%", overflowY: "auto", padding: "var(--space-5)", display: "flex", flexDirection: "column", gap: "var(--space-4)" }}>
        <h2 id="offer-title" style={{ margin: 0, fontSize: "20px" }}>{t("title", { n: customerIds.length })}</h2>

        {result ? (
          <>
            <p data-testid="offer-result" data-sent={result.sent} data-failed={result.failed} role="status" style={{ margin: 0, fontSize: "15px" }}>
              {t("result", { sent: result.sent })}{result.failed > 0 && ` ${t("resultFailed", { failed: result.failed })}`}
            </p>
            <button type="button" className="btn btn-primary" data-testid="offer-done" onClick={() => onClose(true)}>{t("done")}</button>
          </>
        ) : (
          <>
            <div>
              <label htmlFor="offer_lang" style={label}>{t("language")}</label>
              <select id="offer_lang" data-testid="offer-language" className="input" value={lang}
                onChange={(e) => { setLang(e.target.value); setCounts(null); }} style={{ maxWidth: 240 }}>
                {langs.map((l) => <option key={l} value={l}>{LANG_NAMES[l] ?? l}</option>)}
              </select>
            </div>
            <div>
              <span style={label}>{t("image")}</span>
              {imageUrl ? (
                <div style={{ display: "flex", flexDirection: "column", gap: 8, alignItems: "flex-start" }}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={imageUrl} alt="" data-testid="offer-image-preview" style={{ width: "100%", maxHeight: 220, objectFit: "contain", borderRadius: "var(--radius)", background: "rgb(var(--surface-2, 241 245 249))" }} />
                  <button type="button" className="btn btn-secondary" data-testid="offer-image-remove" onClick={() => { setImageUrl(null); setCounts(null); }}>{t("imageRemove")}</button>
                </div>
              ) : (
                <label className="btn btn-secondary" style={{ display: "inline-flex", cursor: imageBusy ? "wait" : "pointer" }}>
                  {imageBusy ? t("imageUploading") : t("imageAdd")}
                  <input type="file" accept="image/jpeg,image/png,image/webp" data-testid="offer-image-input" disabled={imageBusy}
                    style={{ position: "absolute", width: 1, height: 1, opacity: 0 }} onChange={(e) => { void pickImage(e.target.files?.[0]); e.target.value = ""; }} />
                </label>
              )}
              <p style={{ margin: "4px 0 0", fontSize: "12px", color: "rgb(var(--muted))" }}>{t("imageHint")}</p>
            </div>
            <div>
              <label htmlFor="offer_subject" style={label}>{t("subject")}</label>
              <input id="offer_subject" className="input" style={{ width: "100%" }} maxLength={OFFER_SUBJECT_MAX}
                value={subject} onChange={(e) => { setSubject(e.target.value); setCounts(null); }} />
            </div>
            <div>
              <label htmlFor="offer_message" style={label}>{t("message")}</label>
              <textarea id="offer_message" className="input" rows={8} style={{ width: "100%" }} maxLength={OFFER_BODY_MAX}
                value={message} onChange={(e) => { setMessage(e.target.value); setCounts(null); }} />
              <p style={{ margin: "4px 0 0", fontSize: "12px", color: "rgb(var(--muted))" }}>{t("nameHint")}</p>
            </div>
            <div>
              <label htmlFor="offer_code" style={label}>{t("code")}</label>
              <select id="offer_code" data-testid="offer-code" className="input" value={discountId}
                onChange={(e) => { setDiscountId(e.target.value); setCounts(null); }} style={{ maxWidth: 360 }}>
                <option value="">{t("codeNone")}</option>
                {codes.map((d) => (
                  <option key={d.id} value={d.id}>{d.code} · {d.value_type === "percent" ? `−${d.value}%` : `−${d.value}`} ({d.name})</option>
                ))}
              </select>
              <p style={{ margin: "4px 0 0", fontSize: "12px", color: "rgb(var(--muted))" }}>{codes.length ? t("codeHint") : t("codesNone")}</p>
            </div>
            <p style={{ margin: 0, fontSize: "12px", color: "rgb(var(--muted))" }}>{t("footerHint")}</p>

            {tooMany && <p role="alert" style={{ margin: 0, color: "rgb(var(--error))", fontSize: "14px" }}>{t("error.too_many")}</p>}
            {counts && (
              <p data-testid="offer-check" data-recipients={counts.recipients} data-no-email={counts.noEmail} data-opted-out={counts.optedOut}
                style={{ margin: 0, padding: "var(--space-3)", borderRadius: "var(--radius)", background: "rgb(var(--brand) / 0.08)", fontSize: "14px" }}>
                {t("check", { n: counts.recipients })}
                {(counts.noEmail > 0 || counts.optedOut > 0) && ` ${t("skipped", { noEmail: counts.noEmail, optedOut: counts.optedOut })}`}
              </p>
            )}
            {error && <p data-testid="offer-error" role="alert" style={{ margin: 0, color: "rgb(var(--error))", fontSize: "14px" }}>{error}</p>}

            <div style={{ display: "flex", gap: "var(--space-2)", flexWrap: "wrap" }}>
              {counts && counts.recipients > 0 ? (
                <button type="button" className="btn btn-primary" data-testid="offer-send" {...hint(tHint('offerSend'))} disabled={busy || !subject.trim() || !message.trim()}
                  onClick={() => call(false)}>
                  {t("send", { n: counts.recipients })}
                </button>
              ) : (
                <button type="button" className="btn btn-primary" data-testid="offer-preview" {...hint(tHint('offerCheck'))} disabled={busy || imageBusy || tooMany || !subject.trim() || !message.trim()}
                  onClick={() => call(true)}>
                  {t("checkButton")}
                </button>
              )}
              <button type="button" className="btn btn-secondary" data-testid="offer-close" disabled={busy} onClick={() => onClose(false)}>{t("cancel")}</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
