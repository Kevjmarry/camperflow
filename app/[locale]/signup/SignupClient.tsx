"use client";

import { FormEvent, useState } from "react";
import { useParams } from "next/navigation";
import { useTranslations } from "next-intl";
import Link from "next/link";
import StaffAuthShell from "@/components/staff/StaffAuthShell";
import { TRIAL_DAYS } from "@/lib/billing/catalog";
import PasswordInput from '@/components/PasswordInput'

export default function SignupClient({ plan = null }: { plan?: string | null }) {
  const { locale } = useParams<{ locale: string }>();
  const t = useTranslations("signup");

  const [name, setName] = useState("");
  const [companyName, setCompanyName] = useState("");
  const [email, setEmail] = useState("");
  // Epic setup (item 34): the login email is a person's; guests see the company email. Same until changed.
  const [companyEmail, setCompanyEmail] = useState("");
  const [companyEmailEdited, setCompanyEmailEdited] = useState(false);
  const [password, setPassword] = useState("");
  // Support access (232): "Let CamperFlow set up my account"; turned on at the first sign-in.
  const [setupHelp, setSetupHelp] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError("");

    if (password.length < 8) {
      setError(t("error.passwordTooShort"));
      return;
    }

    setLoading(true);
    try {
      const res = await fetch("/api/signup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          full_name: name.trim(),
          company_name: companyName.trim(),
          email: email.trim(),
          company_email: (companyEmailEdited ? companyEmail : email).trim(),
          password,
          plan,
          setup_help: setupHelp,
        }),
      });

      if (!res.ok) {
        const data = await res.json();
        if (data.error === "email_taken") {
          setError(t("error.emailTaken"));
        } else if (data.error === "rate_limited") {
          setError(t("error.rateLimited"));
        } else {
          setError(data.error || t("error.unexpected"));
        }
        return;
      }

      setSuccess(true);
    } catch {
      setError(t("error.unexpected"));
    } finally {
      setLoading(false);
    }
  };

  // Epic setup (item 1): one plain line under each field says what it is for.
  const help = (id: string, text: string) => (
    <p id={`${id}-help`} data-testid={`signup-help-${id}`} style={{ margin: "4px 0 0", fontSize: "13px", color: "rgb(var(--muted))" }}>{text}</p>
  );

  const backLink = (
    <Link
      href={`/${locale}`}
      style={{ fontSize: "14px", color: "rgb(var(--brand))", textDecoration: "none" }}
    >
      ← {t("backToHome")}
    </Link>
  );

  return (
    <StaffAuthShell backLink={backLink}>
      <div className="surface staff-auth-card">
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: "var(--space-6)",
          }}
        >
          <div style={{ textAlign: "center" }}>
            <h1 style={{ fontSize: "28px", color: "rgb(var(--text))" }}>
              {t("title")}
            </h1>
            <p
              style={{
                marginTop: "var(--space-2)",
                fontSize: "16px",
                color: "rgb(var(--muted))",
              }}
            >
              {t("subtitle")}
            </p>
            {/* Launch check 2026-12-27: say which plan was picked on the website and that the trial needs no card. */}
            <p data-testid="signup-plan-line" style={{ marginTop: "var(--space-2)", fontSize: "15px", fontWeight: 600, color: "rgb(var(--brand))" }}>
              {plan
                ? t("planLine", { plan: plan.charAt(0).toUpperCase() + plan.slice(1), days: TRIAL_DAYS })
                : t("trialLine", { days: TRIAL_DAYS })}
            </p>
          </div>

          {success ? (
            <div
              style={{
                padding: "var(--space-4)",
                background: "rgb(var(--success) / 0.1)",
                border: "1px solid rgb(var(--success) / 0.3)",
                borderRadius: "var(--radius)",
                color: "rgb(var(--success))",
                fontSize: "15px",
                textAlign: "center",
              }}
            >
              {t("success")}
            </div>
          ) : (
            <form
              onSubmit={handleSubmit}
              style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)" }}
            >
              <div>
                <label htmlFor="name" className="label">
                  {t("nameLabel")}
                </label>
                <input
                  id="name"
                  name="name"
                  type="text"
                  className="input"
                  placeholder={t("namePlaceholder")}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                  autoComplete="name"
                  autoFocus
                  aria-describedby="name-help"
                  style={{ width: "100%" }}
                />
                {help("name", t("nameHelp"))}
              </div>

              <div>
                <label htmlFor="companyName" className="label">
                  {t("companyNameLabel")}
                </label>
                <input
                  id="companyName"
                  name="companyName"
                  type="text"
                  className="input"
                  placeholder={t("companyNamePlaceholder")}
                  value={companyName}
                  onChange={(e) => setCompanyName(e.target.value)}
                  required
                  autoComplete="organization"
                  aria-describedby="companyName-help"
                  style={{ width: "100%" }}
                />
                {help("companyName", t("companyNameHelp"))}
              </div>

              <div>
                <label htmlFor="email" className="label">
                  {t("emailLabel")}
                </label>
                <input
                  id="email"
                  name="email"
                  type="email"
                  className="input"
                  placeholder={t("emailPlaceholder")}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                  autoComplete="email"
                  aria-describedby="email-help"
                  style={{ width: "100%" }}
                />
                {help("email", t("emailHelp"))}
              </div>

              <div>
                <label htmlFor="companyEmail" className="label">
                  {t("companyEmailLabel")}
                </label>
                <input
                  id="companyEmail"
                  name="companyEmail"
                  type="email"
                  className="input"
                  placeholder={t("companyEmailPlaceholder")}
                  value={companyEmailEdited ? companyEmail : email}
                  onChange={(e) => { setCompanyEmailEdited(true); setCompanyEmail(e.target.value); }}
                  required
                  autoComplete="off"
                  aria-describedby="companyEmail-help"
                  style={{ width: "100%" }}
                />
                {help("companyEmail", t("companyEmailHelp"))}
              </div>

              <div>
                <label htmlFor="password" className="label">
                  {t("passwordLabel")}
                </label>
                <PasswordInput
                  id="password"
                  name="password"
                  className="input"
                  placeholder={t("passwordPlaceholder")}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  autoComplete="new-password"
                  aria-describedby="password-help"
                  style={{ width: "100%" }}
                />
                {help("password", t("passwordHelp"))}
              </div>

              {error && (
                <div
                  style={{
                    padding: "var(--space-3) var(--space-4)",
                    background: "rgb(var(--error) / 0.1)",
                    border: "1px solid rgb(var(--error) / 0.3)",
                    borderRadius: "var(--radius)",
                    color: "rgb(var(--error))",
                    fontSize: "15px",
                  }}
                >
                  {error}
                </div>
              )}

              <label data-testid="signup-setup-help" style={{ display: "flex", gap: "var(--space-2)", alignItems: "flex-start", fontSize: "14px", color: "rgb(var(--text))", cursor: "pointer" }}>
                <input type="checkbox" checked={setupHelp} onChange={(e) => setSetupHelp(e.target.checked)} data-testid="signup-setup-help-box" style={{ marginTop: 3, flexShrink: 0 }} />
                <span>
                  <strong>{t("setupHelp.label")}</strong>
                  <span style={{ display: "block", fontSize: "13px", color: "rgb(var(--muted))", marginTop: 2 }}>{t("setupHelp.help")}</span>
                </span>
              </label>

              <button
                type="submit"
                className="btn btn-primary"
                disabled={loading}
                style={{
                  width: "100%",
                  maxWidth: "100%",
                  boxSizing: "border-box",
                  opacity: loading ? 0.6 : 1,
                  cursor: loading ? "not-allowed" : "pointer",
                }}
              >
                {loading ? t("submitting") : t("submit")}
              </button>
              {/* Launch check 2026-12-27: CamperFlow's own terms and privacy policy (on the website, in this language). */}
              <p data-testid="signup-legal" style={{ margin: 0, fontSize: "13px", color: "rgb(var(--muted))", textAlign: "center" }}>
                {t.rich("agree", {
                  terms: (c) => <a href={`https://www.camperflow.io/${locale}/terms`} target="_blank" rel="noopener noreferrer" data-testid="signup-terms-link" style={{ color: "rgb(var(--brand))" }}>{c}</a>,
                  privacy: (c) => <a href={`https://www.camperflow.io/${locale}/privacy`} target="_blank" rel="noopener noreferrer" data-testid="signup-privacy-link" style={{ color: "rgb(var(--brand))" }}>{c}</a>,
                })}
              </p>
            </form>
          )}

          <p style={{ textAlign: "center", fontSize: "14px", color: "rgb(var(--muted))" }}>
            {t("alreadyHaveAccount")}{" "}
            <Link
              href={`/${locale}/staff/login`}
              style={{ color: "rgb(var(--brand))", textDecoration: "underline" }}
            >
              {t("signIn")}
            </Link>
          </p>
        </div>
      </div>
    </StaffAuthShell>
  );
}
