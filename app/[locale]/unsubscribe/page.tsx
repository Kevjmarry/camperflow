import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { createClient } from "@/lib/supabase/server";

// Unsubscribe from offer emails (migration 143). The link in the email opens this page; the
// guest confirms with one button (so link scanners in mail apps can't unsubscribe anyone).
// No login: the database function works with the secret token alone.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ t?: string; done?: string; c?: string }>;
}

export default async function UnsubscribePage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  const { t: token = "", done, c } = await searchParams;
  const t = await getTranslations({ locale, namespace: "unsubscribe" });

  async function confirm(formData: FormData) {
    "use server";
    const tok = String(formData.get("t") ?? "");
    if (!UUID_RE.test(tok)) redirect(`/${locale}/unsubscribe?done=0`);
    const supabase = await createClient();
    const { data } = await supabase.rpc("unsubscribe_customer_marketing", { p_token: tok });
    if (typeof data === "string") redirect(`/${locale}/unsubscribe?done=1&c=${encodeURIComponent(data)}`);
    redirect(`/${locale}/unsubscribe?done=0`);
  }

  const box: React.CSSProperties = {
    maxWidth: 460, margin: "15vh auto", padding: "var(--space-6)", display: "flex", flexDirection: "column",
    gap: "var(--space-4)", textAlign: "center",
  };

  if (done === "1") {
    return (
      <main className="surface" style={box} data-testid="unsubscribe-done">
        <h1 style={{ margin: 0, fontSize: "22px" }}>{t("doneTitle")}</h1>
        <p style={{ margin: 0 }}>{t("doneText", { company: c ?? "" })}</p>
      </main>
    );
  }
  if (done === "0" || !UUID_RE.test(token)) {
    return (
      <main className="surface" style={box} data-testid="unsubscribe-invalid">
        <h1 style={{ margin: 0, fontSize: "22px" }}>{t("invalidTitle")}</h1>
        <p style={{ margin: 0 }}>{t("invalidText")}</p>
      </main>
    );
  }
  return (
    <main className="surface" style={box}>
      <h1 style={{ margin: 0, fontSize: "22px" }}>{t("title")}</h1>
      <p style={{ margin: 0 }}>{t("text")}</p>
      <form action={confirm}>
        <input type="hidden" name="t" value={token} />
        <button type="submit" className="btn btn-primary" data-testid="unsubscribe-confirm">{t("button")}</button>
      </form>
    </main>
  );
}
