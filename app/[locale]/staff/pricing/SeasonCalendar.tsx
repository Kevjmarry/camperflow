"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { appNow } from '@/lib/time/appNow'
import { useLocale, useTranslations } from "next-intl";
import { hint } from '@/lib/ui/hint'
import { createClient } from "@/lib/supabase/client";
import { addDays, changedSeasons, paint, seasonOn, type DateRange, type SeasonDates } from "@/lib/booking/seasonPaint";
import { CLOSED_LABEL, blockDays, daysIn, planClosed, rangeTimes, type ClosedBlock } from "@/lib/booking/closedDays";

// Season calendar (migration 141, PR B): a year view where staff pick a season and paint days
// with it — drag with a mouse, or tap the first and the last day (phones). Nothing is saved
// until "Save calendar"; then every changed season's ranges are replaced in one call
// (save_season_calendar), so dates can move between seasons without a half-saved state.

type CalSeason = { id: string; name: string; ranges: DateRange[] };
// onNewRange: the "+ New season" brush — picked days fill the season form instead of painting.
// pending: the date ranges currently in that form, outlined so staff see what they picked.
type Props = {
  seasons: CalSeason[]; canEdit: boolean; onSaved: () => Promise<void> | void;
  onNewRange?: (start: string, end: string) => void; pending?: DateRange[];
  // Closed dates per vehicle: saved right away as the vehicle's blocked periods ("Closed").
  closed?: { companyId: string; vehicles: { id: string; name: string }[] };
  // 238: closed days are whole days in the company's time zone, not the browser's.
  timeZone?: string;
};

type BlockRow = { id: string; vehicle_id: string; label: string | null; source_type: string | null; start_at: string; end_at: string };
const ALL = "__all__";

const COLORS = ["#60a5fa", "#f59e0b", "#34d399", "#f472b6", "#a78bfa", "#f87171", "#2dd4bf", "#facc15"];
const ERASE = "__erase__";
const NEW = "__new__";

const toDates = (seasons: CalSeason[]): SeasonDates =>
  Object.fromEntries(seasons.map((s) => [s.id, s.ranges.map((r) => ({ start_date: r.start_date, end_date: r.end_date }))]));

export default function SeasonCalendar({ seasons, canEdit, onSaved, onNewRange, pending = [], closed, timeZone = "UTC" }: Props) {
  const t = useTranslations("staffPricing.calendar");
  const th = useTranslations('hints');
  const locale = useLocale();
  const supabase = useMemo(() => createClient(), []);

  const saved = useMemo(() => toDates(seasons), [seasons]);
  const [draft, setDraft] = useState<SeasonDates | null>(null); // null = no unsaved changes
  const dates = draft ?? saved;
  // Real year on the first render (as on the server), the company clock's right after (React #418).
  const [year, setYear] = useState(() => new Date().getFullYear());
  useEffect(() => { setYear(appNow().getFullYear()); }, []);
  const [brush, setBrush] = useState<string>(seasons[0]?.id ?? (onNewRange ? NEW : ERASE));
  const [anchor, setAnchor] = useState<string | null>(null); // first day of a tap-tap selection
  const [drag, setDrag] = useState<{ from: string; to: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [mode, setMode] = useState<"seasons" | "closed">("seasons");
  const [closedVehicle, setClosedVehicle] = useState<string>(ALL);
  const [closedBrush, setClosedBrush] = useState<"close" | "open">("close");
  const [blocks, setBlocks] = useState<BlockRow[]>([]);

  const closedCompany = closed?.companyId ?? null; // a string, so the loader below stays stable
  const loadBlocks = useCallback(async () => {
    if (!closedCompany) return;
    const { data } = await supabase.from("vehicle_blocks")
      .select("id, vehicle_id, label, source_type, start_at, end_at")
      .eq("company_id", closedCompany)
      .lt("start_at", `${year + 1}-01-15`).gt("end_at", `${year - 1}-12-15`);
    setBlocks((data ?? []) as BlockRow[]);
  }, [closedCompany, supabase, year]);
  useEffect(() => { if (mode === "closed") void loadBlocks(); }, [mode, loadBlocks]);

  const isClosedBlock = (b: BlockRow) => b.source_type === "manual" && b.label === CLOSED_LABEL;
  const closedOf = (vid: string): ClosedBlock[] =>
    blocks.filter((b) => b.vehicle_id === vid && isClosedBlock(b)).map((b) => ({ id: b.id, range: blockDays(b.start_at, b.end_at, timeZone) }));
  const closedVehicles = closed?.vehicles ?? [];
  const targetIds = closedVehicle === ALL ? closedVehicles.map((v) => v.id) : [closedVehicle];
  const closedDays = useMemo(() => {
    if (mode !== "closed" || targetIds.length === 0) return new Set<string>();
    const sets = targetIds.map((vid) => daysIn(closedOf(vid).map((k) => k.range)));
    return new Set([...sets[0]].filter((d) => sets.every((x) => x.has(d))));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, blocks, closedVehicle, closedVehicles.length, timeZone]);
  // Other blocked periods (maintenance, imported calendars): shown, not changed here.
  const otherDays = useMemo(() => {
    if (mode !== "closed" || closedVehicle === ALL) return new Set<string>();
    return daysIn(blocks.filter((b) => b.vehicle_id === closedVehicle && !isClosedBlock(b)).map((b) => blockDays(b.start_at, b.end_at, timeZone)));
  }, [mode, blocks, closedVehicle, timeZone]);

  const applyClosed = async (a: string, b: string) => {
    setBusy(true); setMsg(null);
    let failed = false;
    for (const vid of targetIds) {
      const plan = planClosed(closedOf(vid), a, b, closedBrush === "close");
      for (const id of plan.remove) {
        const r = await fetch(`/api/staff/vehicle-blocks/${id}`, { method: "DELETE" });
        if (!r.ok) failed = true;
      }
      for (const range of plan.add) {
        const { startAt, endAt } = rangeTimes(range, timeZone);
        const r = await fetch("/api/staff/vehicle-blocks", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ vehicleId: vid, blockType: "unavailable", label: CLOSED_LABEL, startAt, endAt }),
        });
        if (!r.ok) failed = true;
      }
    }
    await loadBlocks();
    setMsg(failed ? { ok: false, text: t("closedFailed") } : { ok: true, text: t("closedSaved") });
    setBusy(false);
  };

  const color = useMemo(() => Object.fromEntries(seasons.map((s, i) => [s.id, COLORS[i % COLORS.length]])), [seasons]);
  const nameOf = useMemo(() => Object.fromEntries(seasons.map((s) => [s.id, s.name])), [seasons]);
  const changed = draft ? changedSeasons(saved, draft) : [];

  const years = useMemo(() => {
    const now = appNow().getFullYear();
    const set = new Set<number>([year]);
    for (let y = now - 1; y <= now + 5; y++) set.add(y);
    for (const rs of Object.values(saved)) for (const r of rs) {
      for (let y = Number(r.start_date.slice(0, 4)); y <= Number(r.end_date.slice(0, 4)); y++) set.add(y);
    }
    return [...set].sort((a, b) => a - b);
  }, [saved, year]);

  const apply = (a: string, b: string) => {
    if (!canEdit) return;
    if (mode === "closed") { if (!busy) void applyClosed(a, b); return; }
    if (brush === NEW) {
      if (onNewRange) onNewRange(a <= b ? a : b, a <= b ? b : a);
      return;
    }
    setDraft(paint(dates, brush === ERASE ? null : brush, a, b));
    setMsg(null);
  };

  const inDrag = (d: string) => {
    const sel = drag ?? (anchor ? { from: anchor, to: anchor } : null);
    if (!sel) return false;
    const [lo, hi] = sel.from <= sel.to ? [sel.from, sel.to] : [sel.to, sel.from];
    return lo <= d && d <= hi;
  };

  const isPending = (d: string) => brush === NEW && pending.some((r) => r.start_date && r.end_date && r.start_date <= d && d <= r.end_date);

  const dayAt = (x: number, y: number) =>
    (document.elementFromPoint(x, y) as HTMLElement | null)?.closest<HTMLElement>("[data-date]")?.dataset.date ?? null;

  const onPointerDown = (e: React.PointerEvent) => {
    if (!canEdit || e.pointerType !== "mouse" || e.button !== 0) return; // touch: tap-tap (keeps page scrolling)
    const d = dayAt(e.clientX, e.clientY);
    if (d) setDrag({ from: d, to: d });
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (!drag) return;
    const d = dayAt(e.clientX, e.clientY);
    if (d && d !== drag.to) setDrag({ ...drag, to: d });
  };
  const onPointerUp = () => {
    if (!drag) return;
    if (drag.from !== drag.to) { apply(drag.from, drag.to); setAnchor(null); }
    setDrag(null);
  };
  // A click without dragging: first click marks the start, second one paints up to it.
  const onDayClick = (d: string) => {
    if (!canEdit) return;
    if (anchor) { apply(anchor, d); setAnchor(null); } else { setAnchor(d); }
  };

  const save = async () => {
    if (!draft || changed.length === 0) return;
    setBusy(true); setMsg(null);
    const { error } = await supabase.rpc("save_season_calendar", {
      p_seasons: changed.map((id) => ({ season_id: id, ranges: draft[id] ?? [] })),
    });
    if (error) {
      setMsg({ ok: false, text: error.code === "23P01" ? t("overlap") : error.code === "42501" ? t("noPermission") : error.message });
    } else {
      setMsg({ ok: true, text: t("saved") });
      setDraft(null);
      await onSaved();
    }
    setBusy(false);
  };

  const monthName = (m: number) => new Intl.DateTimeFormat(locale, { month: "long", timeZone: "UTC" }).format(Date.UTC(year, m, 1));
  const weekdays = Array.from({ length: 7 }, (_, i) =>
    new Intl.DateTimeFormat(locale, { weekday: "narrow", timeZone: "UTC" }).format(Date.UTC(2024, 0, 1 + i))); // 2024-01-01 = Monday

  return (
    <div data-testid="season-calendar" style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)" }}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--space-2)", alignItems: "center" }}>
        <button type="button" className="btn btn-secondary" aria-label={t("prevYear")} onClick={() => setYear(year - 1)}>‹</button>
        <select className="input" style={{ width: "auto" }} value={year} data-testid="cal-year"
          onChange={(e) => setYear(Number(e.target.value))} aria-label={t("year")}>
          {years.map((y) => <option key={y} value={y}>{y}</option>)}
        </select>
        <button type="button" className="btn btn-secondary" aria-label={t("nextYear")} onClick={() => setYear(year + 1)}>›</button>
      </div>

      {canEdit && closed && (
        <div role="tablist" style={{ display: "flex", gap: "var(--space-2)" }}>
          {(["seasons", "closed"] as const).map((m) => (
            <button key={m} type="button" role="tab" aria-selected={mode === m} data-testid={`cal-mode-${m}`}
              className={mode === m ? "btn btn-primary" : "btn btn-secondary"} style={{ fontSize: "13px", padding: "4px 12px" }}
              onClick={() => { setMode(m); setAnchor(null); setMsg(null); }}>
              {t(m === "seasons" ? "modeSeasons" : "modeClosed")}
            </button>
          ))}
        </div>
      )}

      {canEdit && mode === "closed" && (
        <>
          <p data-testid="cal-closed-hint" style={{ margin: 0, fontSize: "13px", color: "rgb(var(--muted))" }}>{t("closedHint")}</p>
          <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--space-2)", alignItems: "center" }}>
            <select className="input" style={{ width: "auto" }} data-testid="cal-closed-vehicle" aria-label={t("closedVehicle")}
              value={closedVehicle} onChange={(e) => { setClosedVehicle(e.target.value); setAnchor(null); }}>
              <option value={ALL}>{t("allVehicles")}</option>
              {closedVehicles.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
            </select>
            {(["close", "open"] as const).map((b) => (
              <button key={b} type="button" role="radio" aria-checked={closedBrush === b} data-testid={`cal-brush-${b}`}
                className="btn btn-secondary" onClick={() => { setClosedBrush(b); setAnchor(null); }}
                style={{ fontSize: "13px", outline: closedBrush === b ? "2px solid rgb(var(--brand))" : "none", outlineOffset: 1 }}>
                {t(b === "close" ? "closeDays" : "openDays")}
              </button>
            ))}
          </div>
        </>
      )}

      {canEdit && mode === "seasons" && (
        <>
          <p data-testid="cal-hint" style={{ margin: 0, fontSize: "13px", color: "rgb(var(--muted))" }}>
            {seasons.length === 0 ? t("emptyHint") : brush === NEW ? t("newHint") : t("hint")}
          </p>
          <div role="radiogroup" aria-label={t("brush")} style={{ display: "flex", flexWrap: "wrap", gap: "var(--space-2)" }}>
            {[
              ...(onNewRange ? [{ id: NEW, label: t("newSeason"), c: "transparent" }] : []),
              ...seasons.map((s) => ({ id: s.id, label: s.name, c: color[s.id] })),
              ...(seasons.length ? [{ id: ERASE, label: t("eraser"), c: "transparent" }] : []),
            ].map((b) => (
              <button key={b.id} type="button" role="radio" aria-checked={brush === b.id} data-testid={`cal-brush-${b.id === ERASE ? "erase" : b.id === NEW ? "new" : b.id}`}
                onClick={() => { setBrush(b.id); setAnchor(null); }}
                className="btn btn-secondary"
                style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: "13px", outline: brush === b.id ? "2px solid rgb(var(--brand))" : "none", outlineOffset: 1 }}>
                <span aria-hidden style={{ width: 12, height: 12, borderRadius: 3, background: b.c, border: b.id === ERASE || b.id === NEW ? "1px dashed rgb(var(--muted))" : "none", display: b.id === NEW ? "none" : undefined }} />
                {b.label}
              </button>
            ))}
          </div>
        </>
      )}

      <div
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerLeave={() => setDrag(null)}
        style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(200px, 100%), 1fr))", gap: "var(--space-4)", userSelect: "none" }}>
        {Array.from({ length: 12 }, (_, m) => {
          const first = `${year}-${String(m + 1).padStart(2, "0")}-01`;
          const daysIn = new Date(Date.UTC(year, m + 1, 0)).getUTCDate();
          const lead = (new Date(Date.UTC(year, m, 1)).getUTCDay() + 6) % 7; // Monday first
          return (
            <div key={m}>
              <div style={{ fontSize: "13px", fontWeight: 600, marginBottom: 4, textTransform: "capitalize" }}>{monthName(m)}</div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 2, fontSize: "11px", textAlign: "center" }}>
                {weekdays.map((w, i) => <div key={`w${i}`} style={{ color: "rgb(var(--muted))" }}>{w}</div>)}
                {Array.from({ length: lead }, (_, i) => <div key={`l${i}`} />)}
                {Array.from({ length: daysIn }, (_, i) => {
                  const d = addDays(first, i);
                  const sid = seasonOn(dates, d);
                  const sel = inDrag(d) || isPending(d);
                  const isClosed = closedDays.has(d);
                  const isOther = otherDays.has(d);
                  return (
                    <button key={d} type="button" data-date={d} data-testid={`cal-day-${d}`} data-season={sid ?? ""}
                      data-closed={mode === "closed" ? (isClosed ? "1" : isOther ? "other" : "") : undefined}
                      disabled={!canEdit || (mode === "closed" && busy)} onClick={() => onDayClick(d)}
                      title={isClosed ? `${d} · ${t("closedTitle")}` : sid ? `${d} · ${nameOf[sid]}` : d}
                      style={{
                        padding: "4px 0", border: "none", borderRadius: 3, cursor: canEdit ? "pointer" : "default",
                        background: isClosed ? "repeating-linear-gradient(45deg, #9ca3af 0, #9ca3af 3px, #e5e7eb 3px, #e5e7eb 7px)" : sid ? color[sid] : "rgb(var(--surface))",
                        color: isClosed ? "#111827" : sid ? "#1f2937" : "rgb(var(--text))",
                        textDecoration: isClosed ? "line-through" : undefined,
                        boxShadow: !isClosed && isOther ? "inset 0 -3px 0 #9ca3af" : undefined,
                        outline: sel ? "2px solid rgb(var(--brand))" : "none", outlineOffset: -2, fontSize: "11px",
                      }}>
                      {i + 1}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      {canEdit && mode === "seasons" && seasons.length > 0 && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--space-2)", alignItems: "center" }}>
          <button type="button" className="btn btn-primary" data-testid="cal-save" disabled={busy || changed.length === 0} onClick={save}>
            {t("save")}
          </button>
          <button type="button" className="btn btn-secondary" data-testid="cal-reset" {...hint(th('stCalReset'))} disabled={busy || !draft} onClick={() => { setDraft(null); setAnchor(null); setMsg(null); }}>
            {t("reset")}
          </button>
          {changed.length > 0 && <span style={{ fontSize: "13px", color: "rgb(var(--muted))" }}>{t("unsaved", { n: changed.length })}</span>}
        </div>
      )}
      {msg && (
        <p data-testid="cal-msg" role={msg.ok ? "status" : "alert"} style={{ margin: 0, fontSize: "14px", color: msg.ok ? "rgb(var(--success))" : "rgb(var(--error))" }}>{msg.text}</p>
      )}
    </div>
  );
}
