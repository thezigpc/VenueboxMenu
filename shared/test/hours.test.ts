import { test } from "node:test";
import assert from "node:assert/strict";
import {
  activeSlides,
  describeWhen,
  hoursAllow,
  normalizeHoursRule,
  normalizeSlidePatch,
  openAt,
  type HoursState,
  type PublicSlide,
} from "../src/index.js";

const T = Date.parse("2026-11-28T23:00:00Z");
const min = 60_000;
const iso = (ms: number) => new Date(ms).toISOString();

// Open now, closing in 20 minutes; closed now, opening in 2 hours.
const closingSoon: HoursState = { known: true, open: true, closesAt: iso(T + 20 * min) };
const openLate: HoursState = { known: true, open: true, closesAt: iso(T + 5 * 60 * min) };
const closed: HoursState = { known: true, open: false, opensAt: iso(T + 120 * min) };
const unknown: HoursState = { known: false, open: false };

test("rules validate; minutes stay in range", () => {
  assert.deepEqual(normalizeHoursRule(null), { ok: true, value: null });
  assert.deepEqual(normalizeHoursRule({ show: "open" }), { ok: true, value: { show: "open" } });
  assert.deepEqual(normalizeHoursRule({ show: "closed", minutes: 5 }), { ok: true, value: { show: "closed" } });
  assert.deepEqual(normalizeHoursRule({ show: "closing", minutes: 30 }), { ok: true, value: { show: "closing", minutes: 30 } });
  for (const bad of [{ show: "closing" }, { show: "closing", minutes: 4 }, { show: "closing", minutes: 241 }, { show: "closing", minutes: 7.5 }, { show: "brunch" }, "open", 3]) {
    assert.equal(normalizeHoursRule(bad).ok, false, JSON.stringify(bad));
  }
  assert.equal(normalizeSlidePatch({ hours: { show: "nope" } }).ok, false);
  assert.deepEqual(normalizeSlidePatch({ hours: { show: "open" } }), { ok: true, value: { hours: { show: "open" } } });
});

test("no rule, or hours not known: the slide shows as before", () => {
  for (const h of [null, undefined, unknown, closed, closingSoon]) assert.equal(hoursAllow(null, h, T), true);
  for (const rule of [{ show: "open" as const }, { show: "closed" as const }, { show: "closing" as const, minutes: 30 }]) {
    assert.equal(hoursAllow(rule, null, T), true);
    assert.equal(hoursAllow(rule, unknown, T), true);
  }
});

test("while open / while closed", () => {
  assert.equal(hoursAllow({ show: "open" }, openLate, T), true);
  assert.equal(hoursAllow({ show: "open" }, closed, T), false);
  assert.equal(hoursAllow({ show: "closed" }, closed, T), true);
  assert.equal(hoursAllow({ show: "closed" }, openLate, T), false);
});

test("the snapshot flips at the right second between polls", () => {
  assert.equal(openAt(closingSoon, T + 19 * min), true);
  assert.equal(openAt(closingSoon, T + 20 * min), false, "closed at the close minute");
  assert.equal(openAt(closed, T + 119 * min), false);
  assert.equal(openAt(closed, T + 120 * min), true, "open at the open minute");
  assert.equal(openAt({ known: true, open: true }, T), true, "no closing in sight");
  assert.equal(openAt({ known: true, open: false }, T), false, "no opening in sight");
});

test("last call: only in the last N minutes before a known closing", () => {
  const rule = { show: "closing" as const, minutes: 30 };
  assert.equal(hoursAllow(rule, closingSoon, T), true, "20 min to go");
  assert.equal(hoursAllow(rule, openLate, T), false, "5 h to go");
  assert.equal(hoursAllow(rule, openLate, T + 4.5 * 60 * min), true, "30 min to go, same snapshot");
  assert.equal(hoursAllow(rule, closingSoon, T + 20 * min), false, "closed now");
  assert.equal(hoursAllow(rule, closed, T), false);
  assert.equal(hoursAllow(rule, { known: true, open: true }, T), false, "no known closing");
});

test("activeSlides combines the schedule with the hours rule", () => {
  const s = (id: string, extra: Partial<PublicSlide> = {}): PublicSlide => ({
    id,
    url: `/slides/${id}.jpg`,
    width: 1920,
    height: 1080,
    title: id,
    durationSec: 10,
    schedule: null,
    transition: "crossfade",
    hours: null,
    ...extra,
  });
  const slides = [
    s("menu"),
    s("lastcall", { hours: { show: "closing", minutes: 30 } }),
    s("tomorrow", { hours: { show: "closed" } }),
    // Saturday only (2026-11-28 is a Saturday in UTC), and only while open.
    s("sat", { schedule: { days: [6], start: null, end: null }, hours: { show: "open" } }),
    s("sun", { schedule: { days: [0], start: null, end: null }, hours: { show: "open" } }),
  ];
  const ids = (hours: HoursState | null | undefined) => activeSlides({ slides, timezone: "UTC", hours }, T).map((x) => x.id);
  assert.deepEqual(ids(closingSoon), ["menu", "lastcall", "sat"]);
  assert.deepEqual(ids(openLate), ["menu", "sat"]);
  assert.deepEqual(ids(closed), ["menu", "tomorrow"]);
  // Standalone / hours not set: every rule ignored, schedules still apply (as before).
  assert.deepEqual(ids(null), ["menu", "lastcall", "tomorrow", "sat"]);
  assert.deepEqual(ids(undefined), ["menu", "lastcall", "tomorrow", "sat"]);
});

test("describeWhen", () => {
  assert.equal(describeWhen(null, null), "Always");
  assert.equal(describeWhen(null, { show: "open" }), "While open");
  assert.equal(describeWhen(null, { show: "closing", minutes: 30 }), "Last 30 min before closing");
  assert.equal(describeWhen({ days: [5], start: "16:00", end: "18:00" }, { show: "closed" }), "Fri 4–6 PM, while closed");
  assert.equal(describeWhen({ days: [5], start: "16:00", end: "18:00" }, null), "Fri 4–6 PM");
});
