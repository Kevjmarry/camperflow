"use client";

// "Set up from your website": the vans found on the company's website (or in its documents), on the
// Vehicles page. Each ticked van is created like "Add vehicle" does (/api/staff/vehicles, which
// keeps the plan's van limit), gets its seats and berths, and its photo is copied from the site
// into CamperFlow (/api/staff/vehicles/photo-from-url). Managers and admins only.

import { useMemo } from "react";
import { useTranslations } from "next-intl";
import FoundListPanel from "@/components/staff/setup/FoundListPanel";
import { createClient } from "@/lib/supabase/client";

type Row = Record<string, unknown>;

export default function FoundVans({ companyId, existing, onAdded }: { companyId: string; existing: string[]; onAdded: () => void }) {
  const t = useTranslations("foundLists");
  const supabase = useMemo(() => createClient(), []);
  const str = (v: unknown) => (typeof v === "string" ? v.trim() : v == null ? "" : String(v).trim());
  const num = (v: unknown) => (v === null || v === undefined || v === "" ? null : Number(v));

  return (
    <FoundListPanel kind="vans"
      fields={[
        { key: "name", label: t("fields.vanName") },
        { key: "make", label: t("fields.make") },
        { key: "model", label: t("fields.model") },
        { key: "year", label: t("fields.year"), type: "number" },
        { key: "seats", label: t("fields.seats"), type: "number" },
        { key: "berths", label: t("fields.berths"), type: "number" },
      ]}
      onAccept={async (rows: Row[]) => {
        const taken = new Set(existing.map((n) => n.toLowerCase().trim()));
        for (const r of rows) {
          const year = num(r.year);
          if (!str(r.name) || !str(r.make) || !str(r.model)) return t("errors.vanFields", { name: str(r.name) || "?" });
          if (year === null || !Number.isInteger(year) || year < 1900 || year > 2100) return t("errors.vanYear", { name: str(r.name) });
          if (taken.has(str(r.name).toLowerCase())) return t("errors.vanExists", { name: str(r.name) });
        }
        let photoFailed = 0;
        for (const r of rows) {
          const res = await fetch("/api/staff/vehicles", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name: str(r.name), make: str(r.make), model: str(r.model), year: num(r.year), vehicle_category: "motorhome" }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok || !data?.id) {
            onAdded();
            return data?.error === "vehicle_limit_reached" || data?.error === "over_limit" ? t("errors.vanLimit") : t("errors.vanFailed", { name: str(r.name) });
          }
          taken.add(str(r.name).toLowerCase());
          const seats = num(r.seats), berths = num(r.berths);
          if (seats !== null || berths !== null) {
            await supabase.from("vehicles").update({ seats, berths }).eq("id", data.id).eq("company_id", companyId);
          }
          if (typeof r.photo === "string" && r.photo) {
            const ph = await fetch("/api/staff/vehicles/photo-from-url", {
              method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ vehicleId: data.id, url: r.photo }),
            });
            if (!ph.ok) photoFailed++;
          }
        }
        onAdded();
        return photoFailed ? t("errors.vanPhoto", { count: photoFailed }) : null;
      }}
    />
  );
}
