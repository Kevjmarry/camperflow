"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { OFFER_BODY_MAX, OFFER_MAX_RECIPIENTS, OFFER_SUBJECT_MAX } from "@/lib/customers/offer";

// Offer broadcast (migration 143): write one offer for the ticked clients, check who gets it,
// then send. Each client gets their own email ({name} becomes their first name) with an
// unsubscribe link; clients who unsubscribed or have no email are skipped.

type Counts = { recipients: number; noEmail: number; optedOut: number };
type Props = { customerIds: string[]; returningPercent: number | null; onClose: (sent: boolean) => void };

export default function OfferComposer({ customerIds, returningPercent, onClose }: Props) {
  const t = useTranslations("staffCustomers.offer");
  const locale = useLocale();
  const [subject, setSubject] = useState(() => t("defaultSubject"));
  const [message, setMessage] = useState(() =>
    returningPercent != null ? t("defaultMessageDiscount", { percent: returningPercent }) : t("defaultMessage"));
  const [counts, setCounts] = useState<Counts | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<{ sent: number; failed: number } | null>(null);
  const tooMany = customerIds.length > OFFER_MAX_RECIPIENTS;

  const call = async (preview: boolean) => {
    setBusy(true); setError("");
    try {
      const res = await fetch("/api/staff/customers/offer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ customerIds, subject, message, locale, preview }),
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
                <button type="button" className="btn btn-primary" data-testid="offer-send" disabled={busy || !subject.trim() || !message.trim()}
                  onClick={() => call(false)}>
                  {t("send", { n: counts.recipients })}
                </button>
              ) : (
                <button type="button" className="btn btn-primary" data-testid="offer-preview" disabled={busy || tooMany || !subject.trim() || !message.trim()}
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
