"use client";

import { useState, useEffect, FormEvent } from "react";
import { useRouter, useParams } from "next/navigation";
import { useTranslations } from "next-intl";
import StaffAuthShell from "@/components/staff/StaffAuthShell";
import { createClient } from "@/lib/supabase/client";
import PasswordInput from '@/components/PasswordInput'

export default function StaffInviteAcceptPage() {
  const router = useRouter();
  const { locale } = useParams<{ locale: string }>();
  const t = useTranslations("staffLogin");
  const supabase = createClient();

  const [profileId, setProfileId] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState(false);
  const [sessionReady, setSessionReady] = useState(false);
  const [sessionChecking, setSessionChecking] = useState(true);

  useEffect(() => {
    // Signs in from the invite link itself, never with a session that was already in this
    // browser: otherwise "Set password" would change the password of whoever was logged in.
    // Supabase invite links carry tokens in the URL hash (or a ?code / ?token_hash). The form is
    // shown only when the signed-in user is the one linked to the invited staff profile.
    const initSession = async () => {
      try {
        const params = new URLSearchParams(window.location.search);
        const hash = new URLSearchParams(window.location.hash.replace(/^#/, ""));
        const code = params.get("code");
        const tokenHash = params.get("token_hash");
        const accessToken = hash.get("access_token");
        const refreshToken = hash.get("refresh_token");
        const pid = params.get("profile_id");
        setProfileId(pid);

        const linkError = hash.get("error_description") || params.get("error_description");
        if (linkError) {
          setError(linkError);
          return;
        }

        if ((accessToken && refreshToken) || tokenHash || code) {
          // Only this browser's session is dropped (not the user's sessions elsewhere).
          await supabase.auth.signOut({ scope: "local" });
          const { error: signInError } = accessToken && refreshToken
            ? await supabase.auth.setSession({ access_token: accessToken, refresh_token: refreshToken })
            : tokenHash
              ? await supabase.auth.verifyOtp({ token_hash: tokenHash, type: params.get("type") === "recovery" ? "recovery" : "invite" })
              : await supabase.auth.exchangeCodeForSession(code!);
          if (signInError) {
            setError(signInError.message);
            return;
          }
          // Keep the tokens out of the address bar and history.
          window.history.replaceState(null, "", `${window.location.pathname}${pid ? `?profile_id=${encodeURIComponent(pid)}` : ""}`);
        }

        // No tokens: the page was reloaded after signing in, so the session is in cookies.
        const { data: { user } } = await supabase.auth.getUser();
        if (!user || !pid) {
          setError(t("invite.invalidLink"));
          return;
        }
        const { data: own } = await supabase
          .from("staff_profiles")
          .select("profile_id")
          .eq("profile_id", pid)
          .eq("auth_user_id", user.id)
          .maybeSingle();
        if (!own) {
          setError(t("invite.invalidLink"));
          return;
        }
        setSessionReady(true);
      } catch {
        setError(t("invite.unexpected"));
      } finally {
        setSessionChecking(false);
      }
    };

    initSession();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSetPassword = async (e: FormEvent) => {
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
        return;
      }

      if (profileId) {
        const {
          data: { user },
        } = await supabase.auth.getUser();
        if (user) {
          await supabase
            .from("staff_profiles")
            .update({ auth_user_id: user.id })
            .eq("profile_id", profileId)
            .is("auth_user_id", null);
        }
      }

      setSuccess(true);
      setTimeout(() => {
        router.push(`/${locale}/staff/login`);
      }, 2000);
    } catch {
      setError(t("invite.unexpected"));
    } finally {
      setLoading(false);
    }
  };

  return (
    <StaffAuthShell>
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
              {t("invite.title")}
            </h1>
            <p style={{ marginTop: "var(--space-2)", color: "rgb(var(--muted))" }}>
              {t("invite.subtitle")}
            </p>
          </div>

          {sessionChecking && (
            <p
              style={{
                textAlign: "center",
                color: "rgb(var(--muted))",
                fontSize: "14px",
              }}
            >
              {t("invite.verifying")}
            </p>
          )}

          {!sessionChecking && error && (
            <div
              data-testid="invite-error"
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

          {!sessionChecking && sessionReady && (
            <form
              data-testid="invite-form"
              onSubmit={handleSetPassword}
              style={{
                display: "flex",
                flexDirection: "column",
                gap: "var(--space-4)",
              }}
            >
              <div>
                <label htmlFor="password" className="label">
                  {t("invite.passwordLabel")}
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
                  {t("invite.confirmPasswordLabel")}
                </label>
                <PasswordInput
                  id="confirm-password"
                  name="confirmPassword"
                  className="input"
                  placeholder={t("invite.confirmPasswordPlaceholder")}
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
                  {t("invite.success")}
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
                  {loading ? t("invite.settingUp") : t("invite.setPassword")}
                </button>
              )}
            </form>
          )}
        </div>
      </div>
    </StaffAuthShell>
  );
}
