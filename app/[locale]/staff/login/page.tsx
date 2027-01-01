"use client";

import { useState, useEffect, FormEvent } from "react";
import { useRouter, useParams } from "next/navigation";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import StaffAuthShell from "@/components/staff/StaffAuthShell";
import PasswordInput from '@/components/PasswordInput'

const REMEMBER_EMAIL_KEY = "staff_remembered_email";

type Mode = "login" | "reset";

export default function StaffLoginPage() {
  const router = useRouter();
  const { locale } = useParams<{ locale: string }>();
  const t = useTranslations("staffLogin");
  const supabase = createClient();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [rememberEmail, setRememberEmail] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const saved = localStorage.getItem(REMEMBER_EMAIL_KEY);
    if (saved) {
      setEmail(saved);
      setRememberEmail(true);
    }
  }, []);

  // Back from the sign-up confirmation link (app/api/auth/confirm): say whether it worked, and if
  // another account is still signed in on this device, offer to sign it out first.
  const [confirmState, setConfirmState] = useState<"ok" | "failed" | null>(null);
  const [otherEmail, setOtherEmail] = useState<string | null>(null);
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const state = q.has("confirmed") ? "ok" : q.get("confirm") === "failed" ? "failed" : null;
    if (!state) return;
    setConfirmState(state);
    supabase.auth.getUser().then(({ data }) => setOtherEmail(data.user?.email ?? null), () => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, on arrival
  }, []);
  const signOutOther = async () => {
    await supabase.auth.signOut({ scope: "local" });
    setOtherEmail(null);
  };

  const [mode, setMode] = useState<Mode>("login");
  const [resetSuccess, setResetSuccess] = useState(false);
  // ?forgot=1 (the reset page's "Send me a new link") opens the forgot-password form.
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("forgot") === "1") setMode("reset");
  }, []);

  const switchMode = (next: Mode) => {
    setMode(next);
    setError("");
    setResetSuccess(false);
  };

  const handleLogin = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    setLoading(true);

    try {
      const { error: signInError } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      });

      if (signInError) {
        setError(signInError.message);
        setLoading(false);
        return;
      }

      const { data: userData, error: userError } = await supabase.auth.getUser();

      if (userError || !userData.user) {
        await supabase.auth.signOut();
        setError(t("error.accessDeniedError"));
        setLoading(false);
        return;
      }

      const { data: staffProfile, error: profileError } = await supabase
        .from("staff_profiles")
        .select("id, role, company_id, active, can_manage")
        .eq("auth_user_id", userData.user.id)
        .maybeSingle();

      if (profileError || !staffProfile) {
        await supabase.auth.signOut();
        setError(t("error.accessDeniedError"));
        setLoading(false);
        return;
      }

      if (staffProfile.role !== "admin" && staffProfile.role !== "staff") {
        await supabase.auth.signOut();
        setError(t("error.accessDeniedError"));
        setLoading(false);
        return;
      }

      if (staffProfile.active !== true) {
        await supabase.auth.signOut();
        setError(t("error.accessDeniedError"));
        setLoading(false);
        return;
      }

      if (rememberEmail) {
        localStorage.setItem(REMEMBER_EMAIL_KEY, email.trim());
      } else {
        localStorage.removeItem(REMEMBER_EMAIL_KEY);
      }

      router.push(`/${locale}/staff`);
      router.refresh();
    } catch {
      setError(t("error.unexpected"));
      setLoading(false);
    }
  };

  const handleResetPassword = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    setLoading(true);

    try {
      const origin = window.location.origin;
      const redirectTo = `${origin}/${locale}/staff/reset`;

      const { error: resetError } = await supabase.auth.resetPasswordForEmail(
        email.trim(),
        { redirectTo }
      );

      if (resetError) {
        setError(resetError.message);
        setLoading(false);
        return;
      }

      setResetSuccess(true);
    } catch {
      setError(t("error.unexpected"));
    } finally {
      setLoading(false);
    }
  };

  const backLink =
    mode === "login" ? (
      <Link
        href={`/${locale}`}
        style={{ fontSize: "14px", color: "rgb(var(--brand))", textDecoration: "none" }}
      >
        ← {t("backToHome")}
      </Link>
    ) : (
      <button
        type="button"
        onClick={() => switchMode("login")}
        style={{
          background: "none",
          border: "none",
          padding: 0,
          fontSize: "14px",
          color: "rgb(var(--brand))",
          cursor: "pointer",
          textDecoration: "underline",
        }}
      >
        ← {t("backToSignIn")}
      </button>
    );

  return (
    <StaffAuthShell backLink={backLink}>
      <style>{`
        .staff-login-content {
          gap: var(--space-6);
        }
        .staff-login-form {
          gap: var(--space-4);
        }
        @media (min-width: 540px) {
          .staff-login-content {
            gap: var(--space-8);
          }
          .staff-login-form {
            gap: var(--space-5);
          }
        }
      `}</style>
      <div className="surface staff-auth-card">
        <div
          className="staff-login-content"
          style={{
            display: "flex",
            flexDirection: "column",
          }}
        >
            {/* Heading */}
            <div style={{ textAlign: "center" }}>
              <h1 style={{ fontSize: "28px", color: "rgb(var(--text))" }}>
                {mode === "login" ? t("title") : t("resetRequest.title")}
              </h1>
              <p
                style={{
                  marginTop: "var(--space-2)",
                  fontSize: "16px",
                  color: "rgb(var(--muted))",
                }}
              >
                {mode === "login"
                  ? t("subtitle")
                  : t("resetRequest.subtitle")}
              </p>
            </div>

            {mode === "login" && confirmState && (
              <div data-testid="login-confirm-notice" data-state={confirmState} role="status"
                style={{ padding: "var(--space-3) var(--space-4)", borderRadius: "var(--radius)", fontSize: "14px",
                  border: `1px solid rgb(var(${confirmState === "ok" ? "--success" : "--warning"}) / 0.4)`,
                  background: `rgb(var(${confirmState === "ok" ? "--success" : "--warning"}) / 0.1)`,
                  display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
                <span>{confirmState === "ok" ? t("confirm.ok") : t("confirm.failed")}</span>
                {otherEmail && (
                  <span data-testid="login-confirm-other">
                    {t("confirm.otherSignedIn", { email: otherEmail })}{" "}
                    <button type="button" className="btn btn-secondary" data-testid="login-confirm-signout" onClick={signOutOther}
                      style={{ fontSize: "13px", padding: "4px 10px", marginLeft: 4 }}>{t("confirm.signOut")}</button>
                  </span>
                )}
              </div>
            )}

            {/* ── LOGIN FORM ── */}
            {mode === "login" && (
              <form
                onSubmit={handleLogin}
                className="staff-login-form"
                style={{
                  display: "flex",
                  flexDirection: "column",
                }}
              >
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
                    style={{ width: "100%" }}
                  />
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
                    autoComplete="current-password"
                    style={{ width: "100%" }}
                  />
                  <div style={{ marginTop: "var(--space-2)", textAlign: "right" }}>
                    <button
                      type="button"
                      onClick={() => switchMode("reset")}
                      style={{
                        background: "none",
                        border: "none",
                        padding: "6px 2px",
                        fontSize: "14px",
                        color: "rgb(var(--brand))",
                        cursor: "pointer",
                        textDecoration: "underline",
                      }}
                    >
                      {t("forgotPassword")}
                    </button>
                  </div>
                </div>

                <label
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: "var(--space-2)",
                    fontSize: "14px",
                    color: "rgb(var(--muted))",
                    cursor: "pointer",
                    userSelect: "none",
                  }}
                >
                  <input
                    type="checkbox"
                    checked={rememberEmail}
                    onChange={(e) => setRememberEmail(e.target.checked)}
                    style={{ width: "16px", height: "16px", cursor: "pointer" }}
                  />
                  {t("rememberEmail")}
                </label>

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
                  {loading ? t("signingIn") : t("signIn")}
                </button>
              </form>
            )}

            {/* ── RESET FORM ── */}
            {mode === "reset" && (
              <form
                onSubmit={handleResetPassword}
                className="staff-login-form"
                style={{
                  display: "flex",
                  flexDirection: "column",
                }}
              >
                <div>
                  <label htmlFor="reset-email" className="label">
                    {t("emailLabel")}
                  </label>
                  <input
                    id="reset-email"
                    name="email"
                    type="email"
                    className="input"
                    placeholder={t("emailPlaceholder")}
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    required
                    autoComplete="email"
                    style={{ width: "100%" }}
                  />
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

                {resetSuccess && (
                  <div
                    style={{
                      padding: "var(--space-3) var(--space-4)",
                      background: "rgb(var(--success) / 0.1)",
                      border: "1px solid rgb(var(--success) / 0.3)",
                      borderRadius: "var(--radius)",
                      color: "rgb(var(--success))",
                      fontSize: "15px",
                    }}
                  >
                    {t("resetRequest.checkEmail")}
                  </div>
                )}

                {!resetSuccess && (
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
                    {loading ? t("resetRequest.sending") : t("resetRequest.sendLink")}
                  </button>
                )}

              </form>
            )}

            {/* Launch check 2026-12-27: companies sign up themselves; staff still come by invitation. */}
            {mode === "login" && (
              <p
                data-testid="login-signup-hint"
                style={{
                  textAlign: "center",
                  fontSize: "14px",
                  color: "rgb(var(--muted))",
                  marginTop: "var(--space-2)",
                }}
              >
                {t("newCompany")}{" "}
                <Link href={`/${locale}/signup`} data-testid="login-signup-link" style={{ color: "rgb(var(--brand))", fontWeight: 600 }}>{t("startTrial")}</Link>
                <br />
                {t("staffInvite")}
              </p>
            )}
        </div>
      </div>
    </StaffAuthShell>
  );
}
