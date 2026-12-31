"use client";

import { useState, useEffect, FormEvent } from "react";
import { useRouter, useParams } from "next/navigation";
import { useTranslations } from "next-intl";
import Link from "next/link";
import StaffAuthShell from "@/components/staff/StaffAuthShell";
import { createClient } from "@/lib/supabase/client";
import PasswordInput from '@/components/PasswordInput'

export default function StaffResetPage() {
  const router = useRouter();
  const { locale } = useParams<{ locale: string }>();
  const t = useTranslations("staffLogin");
  const supabase = createClient();

  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState(false);
  const [sessionReady, setSessionReady] = useState(false);
  const [sessionChecking, setSessionChecking] = useState(true);
  // Kevin 2026-12-31 (Grace's resend): a link that could not sign in says why and offers a new one.
  const [linkFailed, setLinkFailed] = useState(false);
  const [linkReason, setLinkReason] = useState("");

  useEffect(() => {
    const initSession = async () => {
      setSessionChecking(true);

      try {
        // The link's own tokens win over a session already in this browser, so a reset link
        // never changes the password of whoever happened to be logged in.
        const hash = window.location.hash;
        const params = new URLSearchParams(hash.startsWith("#") ? hash.slice(1) : hash);
        const accessToken = params.get("access_token");
        const refreshToken = params.get("refresh_token");
        // Supabase also sends links as ?token_hash=…&type=recovery (custom e-mail) or ?code=… (PKCE),
        // and puts a used or expired link's reason in the hash or the query.
        const search = new URLSearchParams(window.location.search);
        const tokenHash = search.get("token_hash");
        const otpType = search.get("type");
        const code = search.get("code");
        const failed = (reason: string) => {
          setLinkFailed(true);
          setLinkReason(reason);
          setError(t("reset.linkUsed"));
        };

        const linkError = params.get("error_description") || search.get("error_description");
        if (linkError) {
          failed(linkError.replace(/\+/g, " "));
          return;
        }

        // A ?code link is swapped for a session by the Supabase client itself as the page loads
        // (getSession below waits for it); only ?token_hash needs signing in here.
        if (tokenHash) {
          await supabase.auth.signOut({ scope: "local" });
          const { error: linkSignInError } = await supabase.auth.verifyOtp({
            token_hash: tokenHash,
            type: otpType === "invite" || otpType === "magiclink" || otpType === "email" ? otpType : "recovery",
          });
          if (linkSignInError) {
            failed(linkSignInError.message);
            return;
          }
          // Keep the one-time key out of the address bar and history.
          window.history.replaceState(null, "", window.location.pathname);
          setSessionReady(true);
          return;
        }

        if (!accessToken || !refreshToken) {
          const { data: existingSession } = await supabase.auth.getSession();
          if (existingSession?.session) {
            if (code) window.history.replaceState(null, "", window.location.pathname);
            setSessionReady(true);
            setSessionChecking(false);
            return;
          }
          if (code) {
            failed("");
            return;
          }
        }

        if (accessToken && refreshToken) {
          await supabase.auth.signOut({ scope: "local" });
          const { error: setSessionError } = await supabase.auth.setSession({
            access_token: accessToken,
            refresh_token: refreshToken,
          });

          if (setSessionError) {
            failed(setSessionError.message);
            setSessionChecking(false);
            return;
          }
          window.history.replaceState(null, "", window.location.pathname);

          // Re-check session after setting it
          const { data: refreshedSession } = await supabase.auth.getSession();

          if (refreshedSession?.session) {
            setSessionReady(true);
          } else {
            setError(t("reset.sessionMissing"));
          }
        } else {
          setLinkFailed(true);
          setError(t("reset.sessionMissing"));
        }
      } catch {
        setError(t("error.unexpected"));
      } finally {
        setSessionChecking(false);
      }
    };

    initSession();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleReset = async (e: FormEvent) => {
    e.preventDefault();
    setError("");

    if (password !== confirmPassword) {
      setError(t("passwordsNoMatch"));
      return;
    }

    if (password.length < 8) {
      setError(t("passwordTooShort"));
      return;
    }

    setLoading(true);

    try {
      const { error: updateError } = await supabase.auth.updateUser({ password });

      if (updateError) {
        setError(updateError.message);
        setLoading(false);
        return;
      }

      setSuccess(true);
      setTimeout(() => {
        router.push(`/${locale}/staff/login`);
      }, 2000);
    } catch {
      setError(t("error.unexpected"));
    } finally {
      setLoading(false);
    }
  };

  const backLink = (
    <Link
      href={`/${locale}/staff/login`}
      style={{ fontSize: "14px", color: "rgb(var(--brand))", textDecoration: "none" }}
    >
      ← {t("backToSignIn")}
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
          {/* Heading */}
          <div style={{ textAlign: "center" }}>
            <h1 style={{ fontSize: "28px", color: "rgb(var(--text))" }}>
              {t("reset.title")}
            </h1>
            <p style={{ marginTop: "var(--space-2)", color: "rgb(var(--muted))" }}>
              {t("reset.subtitle")}
            </p>
          </div>

          {/* Session checking state */}
          {sessionChecking && (
            <p style={{ textAlign: "center", color: "rgb(var(--muted))", fontSize: "14px" }}>
              {t("reset.verifying")}
            </p>
          )}

          {/* Error (session missing or form errors) */}
          {!sessionChecking && error && (
            <div
              data-testid="reset-error"
              style={{
                padding: "var(--space-3) var(--space-4)",
                background: "rgb(var(--error) / 0.1)",
                border: "1px solid rgb(var(--error) / 0.3)",
                borderRadius: "var(--radius)",
                color: "rgb(var(--error))",
                fontSize: "14px",
              }}
            >
              {error}
              {linkReason && (
                <span data-testid="reset-error-reason" style={{ display: "block", marginTop: 4, fontSize: "12px", color: "rgb(var(--muted))" }}>
                  {linkReason}
                </span>
              )}
            </div>
          )}

          {!sessionChecking && linkFailed && !sessionReady && (
            <Link href={`/${locale}/staff/login?forgot=1`} className="btn btn-primary" data-testid="reset-new-link"
              style={{ textAlign: "center", textDecoration: "none" }}>
              {t("reset.newLink")}
            </Link>
          )}

          {/* Form – only rendered once session is confirmed */}
          {!sessionChecking && sessionReady && (
            <form
              data-testid="reset-form"
              onSubmit={handleReset}
              style={{
                display: "flex",
                flexDirection: "column",
                gap: "var(--space-4)",
              }}
            >
              <div>
                <label htmlFor="password" className="label">
                  {t("reset.newPasswordLabel")}
                </label>
                <PasswordInput
                  id="password"
                  name="password"
                  className="input"
                  placeholder={t("passwordMinPlaceholder")}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  autoComplete="new-password"
                  style={{ width: "100%" }}
                />
              </div>

              <div>
                <label htmlFor="confirm-password" className="label">
                  {t("reset.confirmPasswordLabel")}
                </label>
                <PasswordInput
                  id="confirm-password"
                  name="confirmPassword"
                  className="input"
                  placeholder={t("reset.confirmPasswordPlaceholder")}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  required
                  autoComplete="new-password"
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
                    fontSize: "14px",
                  }}
                >
                  {error}
                </div>
              )}

              {success && (
                <div
                  style={{
                    padding: "var(--space-3) var(--space-4)",
                    background: "rgb(var(--success) / 0.1)",
                    border: "1px solid rgb(var(--success) / 0.3)",
                    borderRadius: "var(--radius)",
                    color: "rgb(var(--success))",
                    fontSize: "14px",
                  }}
                >
                  {t("reset.success")}
                </div>
              )}

              {!success && (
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
                  {loading ? t("reset.updating") : t("reset.updatePassword")}
                </button>
              )}
            </form>
          )}
        </div>
      </div>
    </StaffAuthShell>
  );
}