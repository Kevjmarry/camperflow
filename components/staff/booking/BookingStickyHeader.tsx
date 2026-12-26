"use client";

import { useEffect, useState, type RefObject } from "react";
import { getStatusChipStyle } from "@/lib/statusChip";

// Sticky booking bar (widget polish 2026-12-26): once the booking's own heading (number, status,
// customer line) scrolls out of view, a slim bar stays at the top of the screen with the booking
// number, guest name and status, so staff always know which booking they are in. Tapping it goes
// back to the top. The staff top navs are not fixed (they scroll away), so the bar sits at the very
// top, below the iPhone notch (safe-area inset). z-index 40: under dialogs, menus and the bottom nav (49+).

interface Props {
  /** The booking heading block; the bar shows only while it is scrolled out above the screen. */
  targetRef: RefObject<HTMLElement | null>;
  bookingNumber: string;
  guestName: string;
  status: string;
  statusLabel: string;
  backToTopLabel: string;
}

export default function BookingStickyHeader({ targetRef, bookingNumber, guestName, status, statusLabel, backToTopLabel }: Props) {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const el = targetRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(
      ([entry]) => {
        // Only when the heading has gone up past the top (not when it is below, e.g. at first paint).
        setVisible(!entry.isIntersecting && entry.boundingClientRect.top < 0);
      },
      { threshold: 0 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [targetRef]);

  const backToTop = () => {
    const reduce = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    window.scrollTo({ top: 0, behavior: reduce ? "auto" : "smooth" });
  };

  const name = guestName.replace(/^(\[\?\]|\?)\s*/, "").trim();

  return (
    <div
      className="booking-sticky-header"
      data-testid="booking-sticky-header"
      data-visible={visible ? "true" : "false"}
      aria-hidden={!visible}
    >
      <style>{`
        .booking-sticky-header {
          position: fixed;
          top: 0;
          left: 0;
          right: 0;
          z-index: 40;
          padding-top: env(safe-area-inset-top);
          background: rgb(var(--surface));
          border-bottom: 1px solid rgb(var(--border));
          box-shadow: 0 1px 4px rgb(0 0 0 / 0.08);
          transform: translateY(0);
          transition: transform 160ms ease, visibility 160ms;
        }
        .booking-sticky-header[data-visible="false"] {
          transform: translateY(-100%);
          visibility: hidden;
          pointer-events: none;
        }
        @media (prefers-reduced-motion: reduce) {
          .booking-sticky-header { transition: none; }
        }
        @media print {
          .booking-sticky-header { display: none; }
        }
      `}</style>
      {/* Only while shown, so the hidden bar never doubles the booking number on the page. */}
      {visible && <button
        type="button"
        onClick={backToTop}
        tabIndex={visible ? 0 : -1}
        aria-label={`${backToTopLabel}: ${bookingNumber}`}
        title={backToTopLabel}
        style={{
          all: "unset",
          boxSizing: "border-box",
          cursor: "pointer",
          display: "flex",
          alignItems: "center",
          gap: "var(--space-2)",
          width: "100%",
          maxWidth: "1400px",
          margin: "0 auto",
          height: "44px",
          padding: "0 var(--space-4)",
          fontSize: "14px",
          color: "rgb(var(--text))",
        }}
      >
        <span aria-hidden="true" style={{ color: "rgb(var(--muted))", fontSize: "12px", flexShrink: 0 }}>▲</span>
        <strong data-testid="booking-sticky-number" style={{ fontWeight: 600, whiteSpace: "nowrap", flexShrink: 0 }}>{bookingNumber}</strong>
        {name && (
          <span style={{ color: "rgb(var(--muted))", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", minWidth: 0 }}>
            · {name}
          </span>
        )}
        <span style={{ ...getStatusChipStyle(status), fontSize: "12px", marginLeft: "auto", flexShrink: 0, whiteSpace: "nowrap" }}>
          {statusLabel}
        </span>
      </button>}
    </div>
  );
}
