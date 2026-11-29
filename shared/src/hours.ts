// Slides tied to the venue's business hours (SDK 0.24.0): "only while open", "only while
// closed", or "only in the last N minutes before closing" (a last-call slide).
//
// The server asks the box (bg.venueOpen()) and puts the answer in the playlist; this file
// decides, moment by moment, whether a rule lets a slide show. When the hours aren't known
// (standalone, an older box, or the venue hasn't set them) every rule is ignored, so the
// menu runs exactly as it did before.

export type HoursRule = { show: "open" } | { show: "closed" } | { show: "closing"; minutes: number };

/** The box's answer, as the playlist carries it (only when known). ISO times. */
export interface HoursState {
  known: boolean;
  open: boolean;
  /** While closed: when it opens next. */
  opensAt?: string;
  /** While open: when it closes. */
  closesAt?: string;
}

export const CLOSING_MINUTES = [5, 240] as const;
export const DEFAULT_CLOSING_MINUTES = 30;

import { describeSchedule } from "./schedule.js";
import type { Schedule } from "./types.js";

type Result<T> = { ok: true; value: T } | { ok: false; error: string };

/** Validates a slide's hours rule; null = none (the default). */
export function normalizeHoursRule(v: unknown): Result<HoursRule | null> {
  if (v === null || v === undefined) return { ok: true, value: null };
  const r = v as { show?: unknown; minutes?: unknown };
  if (typeof r !== "object") return { ok: false, error: "Unknown business-hours rule." };
  if (r.show === "open" || r.show === "closed") return { ok: true, value: { show: r.show } };
  if (r.show === "closing") {
    const m = r.minutes;
    if (typeof m !== "number" || !Number.isInteger(m) || m < CLOSING_MINUTES[0] || m > CLOSING_MINUTES[1]) {
      return { ok: false, error: `Before closing: ${CLOSING_MINUTES[0]}–${CLOSING_MINUTES[1]} minutes.` };
    }
    return { ok: true, value: { show: "closing", minutes: m } };
  }
  return { ok: false, error: "Unknown business-hours rule." };
}

const ms = (iso: string | undefined): number => (iso ? Date.parse(iso) : Number.NaN);

/**
 * Is the venue open at `now`, from a snapshot taken a little earlier? The snapshot says
 * when it next changes, so a TV between polls still flips at the right second.
 */
export function openAt(hours: HoursState, now: number): boolean {
  if (hours.open) {
    const close = ms(hours.closesAt);
    return !(close <= now);
  }
  const open = ms(hours.opensAt);
  return open <= now;
}

/** Does this slide's rule let it show at `now`? No rule, or hours not known: yes. */
export function hoursAllow(rule: HoursRule | null | undefined, hours: HoursState | null | undefined, now: number): boolean {
  if (!rule || !hours || !hours.known) return true;
  const isOpen = openAt(hours, now);
  if (rule.show === "open") return isOpen;
  if (rule.show === "closed") return !isOpen;
  // Last call: open, and within the last N minutes before a known closing time.
  const close = ms(hours.closesAt);
  if (!hours.open || !Number.isFinite(close)) return false;
  return now < close && now >= close - rule.minutes * 60_000;
}

/** "While open", "While closed", "Last 30 min before closing". */
export function describeHoursRule(rule: HoursRule | null | undefined): string {
  if (!rule) return "";
  if (rule.show === "open") return "While open";
  if (rule.show === "closed") return "While closed";
  return `Last ${rule.minutes} min before closing`;
}

/** A slide's schedule and hours rule together: "Always", "While open", "Fri 4–6 PM, while open". */
export function describeWhen(schedule: Schedule | null, rule: HoursRule | null | undefined): string {
  const h = describeHoursRule(rule);
  if (!h) return describeSchedule(schedule);
  if (!schedule) return h;
  return `${describeSchedule(schedule)}, ${h.charAt(0).toLowerCase()}${h.slice(1)}`;
}
