"use client";

// Item 5: the WhatsApp message for a pre-arrival / return-prep reminder. Starts with the ready-made
// message (the one Operations sends when the company keeps it), placeholders go in with buttons
// instead of typed {curly} names, and a preview shows what the guest gets.

import { useRef } from "react";
import { useLocale, useTranslations } from "next-intl";
import { defaultReminderMessage, REMINDER_PLACEHOLDERS, type ReminderKind } from "@/lib/whatsapp/reminderDefaults";
import { replaceTemplatePlaceholders } from "@/lib/whatsapp/replaceTemplatePlaceholders";
import { hint } from '@/lib/ui/hint'

type Props = {
  id: string;
  kind: ReminderKind;
  label: string;
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean;
};

export default function ReminderMessageEditor({ id, kind, label, value, onChange, disabled }: Props) {
  const t = useTranslations("staffCompany.reminders.msg");
  const tHint = useTranslations('hints');
  const locale = useLocale();
  const ref = useRef<HTMLTextAreaElement>(null);
  const ready = defaultReminderMessage(kind, locale);
  const text = value && value.trim() ? value : ready;
  const isReady = text === ready;

  const insert = (key: string) => {
    const el = ref.current;
    const token = `{${key}}`;
    const start = el?.selectionStart ?? text.length;
    const end = el?.selectionEnd ?? text.length;
    const next = text.slice(0, start) + token + text.slice(end);
    onChange(next);
    requestAnimationFrame(() => {
      if (!el) return;
      el.focus();
      el.setSelectionRange(start + token.length, start + token.length);
    });
  };

  const preview = replaceTemplatePlaceholders(text, {
    customer_name: t("sample.customer_name"),
    vehicle_name: t("sample.vehicle_name"),
    pickup_date: t("sample.pickup_date"),
    return_date: t("sample.return_date"),
    guest_link: "https://app.camperflow.io/…",
    booking_code: "CF-1024",
    company_phone: "",
    map_link: "https://maps.app.goo.gl/…",
  });

  return (
    <div data-testid={`reminder-msg-${kind}`} style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)", maxWidth: 560 }}>
      <label htmlFor={id} className="label">{label}</label>
      {isReady && <p className="helper-text" data-testid={`reminder-msg-ready-${kind}`} style={{ margin: 0 }}>{t("ready")}</p>}
      <textarea
        id={id} ref={ref} className="input" rows={5} value={text} disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        style={{ width: "100%", resize: "vertical", fontFamily: "inherit" }}
      />
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
        <span style={{ fontSize: "13px", color: "rgb(var(--muted))" }}>{t("insert")}</span>
        {REMINDER_PLACEHOLDERS.map((k) => (
          <button key={k} type="button" className="btn btn-secondary" disabled={disabled} data-testid={`reminder-insert-${kind}-${k}`} {...hint(tHint('stReminderInsert'))}
            onClick={() => insert(k)} style={{ fontSize: "12px", padding: "2px 8px", minHeight: 28 }}>
            + {t(`ph.${k}`)}
          </button>
        ))}
        {!isReady && (
          <button {...hint(tHint('reminderReset'))} type="button" className="btn btn-secondary" disabled={disabled} data-testid={`reminder-reset-${kind}`}
            onClick={() => onChange("")} style={{ fontSize: "12px", padding: "2px 8px", minHeight: 28 }}>
            {t("reset")}
          </button>
        )}
      </div>
      <div data-testid={`reminder-preview-${kind}`} style={{ fontSize: "13px", background: "rgb(var(--success) / 0.08)", border: "1px solid rgb(var(--border))", borderRadius: "var(--radius)", padding: "var(--space-3)", whiteSpace: "pre-wrap" }}>
        <strong style={{ display: "block", marginBottom: 4 }}>{t("preview")}</strong>
        {preview}
      </div>
    </div>
  );
}
