import { test } from "node:test";
import assert from "node:assert/strict";
import { initialRotation, nextItem, stepSlide, type Playlist, type PublicSlide, type RotationState, type ShowItem } from "../src/index.js";

const slide = (id: string, extra: Partial<PublicSlide> = {}): PublicSlide => ({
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

type P = Pick<Playlist, "slides" | "timezone" | "weather" | "defaultDurationSec">;
const weather = (mode: "minutes" | "slides", every: number) =>
  ({ mode, every, durationSec: 15, forecast: "hours", data: {} }) as unknown as Playlist["weather"];

/** Runs the rotation for n steps, advancing the clock by each item's duration. */
function run(p: P | ((i: number) => P), n: number, start = Date.parse("2026-11-11T18:00:00Z")) {
  let state = initialRotation(start);
  let now = start;
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    const r = nextItem(state, typeof p === "function" ? p(i) : p, now);
    state = r.state;
    now += r.item.durationMs;
    out.push(label(r.item));
  }
  return out;
}
const label = (it: ShowItem) => (it.kind === "slide" ? it.slide.id : it.kind);

test("slides loop in order", () => {
  const p: P = { slides: [slide("a"), slide("b"), slide("c")], timezone: "UTC", weather: null, defaultDurationSec: 10 };
  assert.deepEqual(run(p, 7), ["a", "b", "c", "a", "b", "c", "a"]);
});

test("weather after every N slides, never twice in a row", () => {
  const p: P = { slides: [slide("a"), slide("b"), slide("c")], timezone: "UTC", weather: weather("slides", 2), defaultDurationSec: 10 };
  assert.deepEqual(run(p, 8), ["a", "b", "weather", "c", "a", "weather", "b", "c"]);
});

test("weather every N minutes", () => {
  // 10 s slides, weather every minute: six slides fit before it's due.
  const p: P = { slides: [slide("a"), slide("b")], timezone: "UTC", weather: weather("minutes", 1), defaultDurationSec: 10 };
  const seq = run(p, 9);
  assert.deepEqual(seq, ["a", "b", "a", "b", "a", "b", "weather", "a", "b"]);
});

test("out-of-schedule slides are skipped", () => {
  // Never on: a schedule for a day that isn't today (2026-11-11 is a Wednesday).
  const p: P = {
    slides: [slide("a"), slide("brunch", { schedule: { days: [0], start: null, end: null } }), slide("c")],
    timezone: "UTC",
    weather: null,
    defaultDurationSec: 10,
  };
  assert.deepEqual(run(p, 4), ["a", "c", "a", "c"]);
});

test("nothing on: 'coming soon', with the weather still taking its turn", () => {
  const empty: P = { slides: [], timezone: "UTC", weather: null, defaultDurationSec: 10 };
  assert.deepEqual(run(empty, 2), ["empty", "empty"]);
  const withWeather: P = { ...empty, weather: weather("slides", 1) };
  assert.deepEqual(run(withWeather, 4), ["empty", "weather", "empty", "weather"]);
});

test("keeps its place when the playlist changes under it", () => {
  const before = [slide("a"), slide("b"), slide("c"), slide("d")];
  const afterDelete = [slide("a"), slide("c"), slide("d")]; // b deleted while it was on screen
  const seq = run((i) => ({ slides: i < 2 ? before : afterDelete, timezone: "UTC", weather: null, defaultDurationSec: 10 }), 4);
  assert.deepEqual(seq, ["a", "b", "c", "d"]);
});

test("each slide's own duration is used", () => {
  const p: P = { slides: [slide("a", { durationSec: 30 })], timezone: "UTC", weather: null, defaultDurationSec: 10 };
  const r = nextItem(initialRotation(0), p, 0);
  assert.equal(r.item.durationMs, 30_000);
});

// Manual moves: the TV's remote, a keyboard, a tap.
test("stepSlide: next and previous among the slides on now, wrapping", () => {
  const now = Date.parse("2026-11-11T18:00:00Z"); // a Wednesday
  const p = {
    slides: [slide("a"), slide("brunch", { schedule: { days: [0], start: null, end: null } }), slide("b"), slide("c")],
    timezone: "UTC",
  };
  let st: RotationState = initialRotation(now);
  const go = (dir: 1 | -1) => {
    const r = stepSlide(st, p, now, dir)!;
    st = r.state;
    return `${(r.item as { slide: PublicSlide }).slide.id} ${r.position.index}/${r.position.count}`;
  };
  // Nothing shown yet: next is the first, previous the last.
  assert.equal(stepSlide(st, p, now, -1)?.position.index, 3);
  assert.deepEqual([go(1), go(1), go(1), go(1)], ["a 1/3", "b 2/3", "c 3/3", "a 1/3"], "skips Sunday brunch, wraps");
  assert.deepEqual([go(-1), go(-1), go(-1)], ["c 3/3", "b 2/3", "a 1/3"]);
});

test("stepSlide: from the weather, back is the slide before it; a manual move doesn't count toward the weather", () => {
  const now = Date.parse("2026-11-11T18:00:00Z");
  const p = { slides: [slide("a"), slide("b"), slide("c")], timezone: "UTC" };
  const onWeather: RotationState = { lastSlideId: "b", lastIndex: 1, sinceWeather: 0, lastWeatherAt: now, lastKind: "weather" };
  assert.equal((stepSlide(onWeather, p, now, -1)!.item as { slide: PublicSlide }).slide.id, "b");
  assert.equal((stepSlide(onWeather, p, now, 1)!.item as { slide: PublicSlide }).slide.id, "c");
  assert.equal(stepSlide({ ...onWeather, lastKind: "slide", sinceWeather: 2 }, p, now, 1)!.state.sinceWeather, 2);
});

test("stepSlide: the current slide was deleted; nothing on", () => {
  const now = Date.parse("2026-11-11T18:00:00Z");
  const p = { slides: [slide("a"), slide("c"), slide("d")], timezone: "UTC" }; // "b" (index 1) is gone
  const st: RotationState = { lastSlideId: "b", lastIndex: 1, sinceWeather: 0, lastWeatherAt: now, lastKind: "slide" };
  assert.equal((stepSlide(st, p, now, 1)!.item as { slide: PublicSlide }).slide.id, "c");
  assert.equal((stepSlide(st, p, now, -1)!.item as { slide: PublicSlide }).slide.id, "a");
  assert.equal(stepSlide(st, { slides: [], timezone: "UTC" }, now, 1), null);
  const sundayOnly = { slides: [slide("brunch", { schedule: { days: [0], start: null, end: null } })], timezone: "UTC" };
  assert.equal(stepSlide(st, sundayOnly, now, 1), null);
});
