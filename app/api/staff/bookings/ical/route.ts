/**
 * POST /api/staff/bookings/ical
 *
 * iCal ingestion foundation.
 *
 * Accepts an iCal feed URL, fetches it server-side, parses all VEVENTs, and
 * normalises them into ImportPreviewRow[] — the same shape the existing
 * /api/staff/bookings/import route consumes for writing to the database.
 *
 * This route is intentionally read-only / preview-only. Actual DB writes go
 * through the existing import route once the staff has reviewed and vehicle-
 * matched the preview rows.
 *
 * Request body:
 *   {
 *     url:              string   — the iCal feed URL (http / https only)
 *     vehicleReference: string   — human name used for vehicle matching later
 *     vehicleId?:       string   — if already known, pre-fills matchedVehicleId
 *   }
 *
 * Response:
 *   {
 *     rows:       ImportPreviewRow[]
 *     eventCount: number   — total VEVENTs found (including skipped ones)
 *     sourceUrl:  string
 *   }
 */

import { createClient } from "@/lib/supabase/server";
import { NextRequest, NextResponse } from "next/server";
import { parseICalEvents } from "@/lib/bookings/import/parseICalEvents";
import { normalizeICalEvent } from "@/lib/bookings/import/normalizeICalEvent";
import type { ImportPreviewRow } from "@/lib/bookings/import/types";
import { checkUrl, fetchPublic, type PageError } from "@/lib/onboarding/fetchPage";

// ── constants ─────────────────────────────────────────────────────────────────

/** Maximum size of a fetched iCal feed (2 MB). Prevents memory abuse. */
const MAX_FEED_BYTES = 2 * 1024 * 1024;

// Launch security (226 pass): the feed is fetched with fetchPublic (lib/onboarding/fetchPage.ts),
// like "photo from URL": public addresses only (no localhost / private / cloud-metadata
// addresses, checked on every redirect and inside the connection's own DNS lookup), default
// ports, at most 3 redirects, 10 s timeout, size cap. The answer carries only a short error
// code, never the other server's status text or content.
const FEED_ERRORS: Record<PageError, string> = {
  bad_url: "url must be a public http or https URL",
  blocked_url: "url must be a public http or https URL",
  unreachable: "The calendar feed could not be fetched",
  too_large: `Feed exceeds the ${MAX_FEED_BYTES / 1024 / 1024} MB limit`,
  not_html: "The calendar feed could not be fetched",
};

// ── route handler ─────────────────────────────────────────────────────────────

export async function POST(request: NextRequest) {
  try {
    // ── auth ──────────────────────────────────────────────────────────────────
    const cronSecret = process.env.CRON_SECRET?.trim();
    const authHeader = (request.headers.get("authorization") ?? "").trim();
    const isInternalCronCall =
      cronSecret && cronSecret.length > 0 && authHeader === `Bearer ${cronSecret}`;

    if (!isInternalCronCall) {
      const supabase = await createClient();
      const { data: { user }, error: authError } = await supabase.auth.getUser();
      if (authError || !user) {
        return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
      }
      const { data: staffProfile, error: profileError } = await supabase
        .from("staff_profiles")
        .select("company_id, role, can_manage")
        .eq("auth_user_id", user.id)
        .single();
      if (profileError || !staffProfile) {
        return NextResponse.json({ error: "Staff profile not found" }, { status: 403 });
      }
      if (staffProfile.role !== "admin" && !staffProfile.can_manage) {
        return NextResponse.json({ error: "Insufficient permissions" }, { status: 403 });
      }
    }

    // ── request body ──────────────────────────────────────────────────────────
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
    }

    const rawUrl: unknown = body.url;
    const vehicleReference: string =
      typeof body.vehicleReference === "string" ? body.vehicleReference.trim() : "";
    const vehicleId: string | null =
      typeof body.vehicleId === "string" && body.vehicleId.trim()
        ? body.vehicleId.trim()
        : null;

    if (typeof rawUrl !== "string" || !rawUrl.trim()) {
      return NextResponse.json({ error: "Missing url" }, { status: 400 });
    }

    const feedUrl = checkUrl(rawUrl.trim());
    if (!feedUrl) {
      return NextResponse.json({ error: FEED_ERRORS.bad_url }, { status: 400 });
    }

    // ── fetch feed ────────────────────────────────────────────────────────────
    const fetched = await fetchPublic(feedUrl.toString(), "ical", MAX_FEED_BYTES);
    if ("error" in fetched) {
      const status = fetched.error === "bad_url" || fetched.error === "blocked_url" ? 400 : 502;
      return NextResponse.json({ error: FEED_ERRORS[fetched.error] }, { status });
    }
    const icsText = fetched.body.toString("utf-8");

    // ── parse ─────────────────────────────────────────────────────────────────
    const rawEvents = parseICalEvents(icsText);
    const eventCount = rawEvents.length;

    // ── normalise → ImportPreviewRow[] ────────────────────────────────────────
    // Pass vehicleReference directly (may be "" in multi_vehicle mode).
    // normalizeICalEvent will derive a per-event reference from LOCATION when
    // vehicleReference is empty — which is how Bookingmood multi-calendar feeds
    // carry the unit/product name. The old hostname fallback is intentionally
    // removed; a bare hostname is not a useful vehicle reference.

    const rows: ImportPreviewRow[] = rawEvents.map((event, index) => {
      const rowNumber = index + 1;

      try {
        const normalized = normalizeICalEvent(event, vehicleReference);

        // Skip CANCELLED events — they represent removed bookings and should
        // not be created or updated unless the caller explicitly handles them.
        if (normalized.externalStatus === "CANCELLED") {
          return {
            rowNumber,
            rawPayload: normalized.rawMetadata,
            normalized,
            matchStatus: "unmatched",
            matchedVehicleId: null,
            matchedBookingId: null,
            actionType: "skip",
            actionReason: "External status is CANCELLED",
          };
        }

        // Blocked periods require at least a date range and an ID
        if (normalized.bookingType === "blocked_period") {
          if (!normalized.sourceBookingId || !normalized.pickupAt || !normalized.returnAt) {
            return {
              rowNumber,
              rawPayload: normalized.rawMetadata,
              normalized,
              matchStatus: "unmatched",
              matchedVehicleId: null,
              matchedBookingId: null,
              actionType: "error",
              errorMessage: "Blocked period is missing UID or date range.",
            };
          }
          return {
            rowNumber,
            rawPayload: normalized.rawMetadata,
            normalized,
            matchStatus: vehicleId ? "matched" : "unmatched",
            matchedVehicleId: vehicleId,
            matchedBookingId: null,
            actionType: "block",
          };
        }

        // Regular booking — require UID and date range; customer name is
        // optional at preview stage (iCal feeds rarely include PII).
        if (!normalized.sourceBookingId || !normalized.pickupAt || !normalized.returnAt) {
          return {
            rowNumber,
            rawPayload: normalized.rawMetadata,
            normalized,
            matchStatus: "unmatched",
            matchedVehicleId: null,
            matchedBookingId: null,
            actionType: "error",
            errorMessage: "Event is missing UID or date range.",
          };
        }

        return {
          rowNumber,
          rawPayload: normalized.rawMetadata,
          normalized,
          matchStatus: vehicleId ? "matched" : "unmatched",
          matchedVehicleId: vehicleId,
          matchedBookingId: null,
          actionType: "create",
        };
      } catch (err) {
        return {
          rowNumber,
          rawPayload: {},
          normalized: null,
          matchStatus: "unmatched",
          matchedVehicleId: null,
          matchedBookingId: null,
          actionType: "error",
          errorMessage:
            err instanceof Error ? err.message : "Failed to normalise event",
        };
      }
    });

    return NextResponse.json({ rows, eventCount, sourceUrl: feedUrl.toString() });
  } catch (err: unknown) {
    console.error("iCal ingestion route error:", err);
    const message = err instanceof Error ? err.message : "Internal server error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
