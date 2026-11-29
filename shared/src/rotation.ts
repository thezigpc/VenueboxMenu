// What the TV shows next: the slides that are on right now, in order, with the weather
// slipped in every N minutes or every N slides. Pure, so it's tested without a browser.

import { hoursAllow } from "./hours.js";
import { isScheduledNow } from "./schedule.js";
import type { Playlist, PublicSlide } from "./types.js";

export type ShowItem =
  | { kind: "slide"; slide: PublicSlide; durationMs: number }
  | { kind: "weather"; durationMs: number }
  /** Nothing to show: "Menu coming soon". */
  | { kind: "empty"; durationMs: number };

export interface RotationState {
  lastSlideId: string | null;
  /** Position of the last slide in the playlist, for when that slide has since been deleted. */
  lastIndex: number;
  /** Slides (or "coming soon" screens) shown since the weather last was. */
  sinceWeather: number;
  lastWeatherAt: number;
  lastKind: ShowItem["kind"] | null;
}

export function initialRotation(now: number): RotationState {
  // The weather waits one interval before its first showing: the menu comes first.
  return { lastSlideId: null, lastIndex: -1, sinceWeather: 0, lastWeatherAt: now, lastKind: null };
}

/** What decides which slides are on: the slides, the time zone and (optionally) the venue's hours. */
type OnInputs = Pick<Playlist, "slides" | "timezone"> & Partial<Pick<Playlist, "hours">>;

/**
 * The slides that are on at `now`: their schedule (in the playlist's time zone) and their
 * business-hours rule both allow it. Hours not known: the rule is ignored.
 */
export function activeSlides(playlist: OnInputs, now: number): PublicSlide[] {
  return playlist.slides.filter((s) => isScheduledNow(s.schedule, now, playlist.timezone) && hoursAllow(s.hours, playlist.hours, now));
}

const MIN_MS = 2_000;

export function nextItem(
  state: RotationState,
  playlist: OnInputs & Pick<Playlist, "weather" | "defaultDurationSec">,
  now: number,
): { item: ShowItem; state: RotationState } {
  const w = playlist.weather;
  const weatherDue =
    !!w &&
    state.lastKind !== "weather" &&
    (w.mode === "minutes" ? now - state.lastWeatherAt >= w.every * 60_000 : state.sinceWeather >= w.every);
  if (w && weatherDue) {
    return {
      item: { kind: "weather", durationMs: Math.max(MIN_MS, w.durationSec * 1000) },
      state: { ...state, sinceWeather: 0, lastWeatherAt: now, lastKind: "weather" },
    };
  }

  const slides = playlist.slides;
  const on = new Set(activeSlides(playlist, now).map((s) => s.id));
  if (on.size === 0) {
    return {
      item: { kind: "empty", durationMs: Math.max(MIN_MS, playlist.defaultDurationSec * 1000) },
      state: { ...state, sinceWeather: state.sinceWeather + 1, lastKind: "empty" },
    };
  }
  let from = state.lastSlideId ? slides.findIndex((s) => s.id === state.lastSlideId) : -1;
  if (from < 0) from = Math.min(state.lastIndex, slides.length) - (state.lastSlideId ? 1 : 0);
  for (let step = 1; step <= slides.length; step++) {
    const i = (((from + step) % slides.length) + slides.length) % slides.length;
    const slide = slides[i];
    if (!on.has(slide.id)) continue;
    return {
      item: { kind: "slide", slide, durationMs: Math.max(MIN_MS, slide.durationSec * 1000) },
      state: { ...state, lastSlideId: slide.id, lastIndex: i, sinceWeather: state.sinceWeather + 1, lastKind: "slide" },
    };
  }
  // Unreachable (on.size > 0), but keep the TV going regardless.
  return { item: { kind: "empty", durationMs: playlist.defaultDurationSec * 1000 }, state: { ...state, lastKind: "empty" } };
}

/**
 * A manual move (the TV's remote, a keyboard, a tap): the next (dir 1) or previous (-1)
 * slide that's on at `now`, wrapping around. Weather and "coming soon" are skipped. From the
 * weather slide, "previous" is the slide shown before it and "next" the one after. null when
 * no slide is on. `position` is the slide's place among the slides on now, for "2 / 7".
 */
export function stepSlide(
  state: RotationState,
  playlist: OnInputs,
  now: number,
  dir: 1 | -1,
): { item: ShowItem; state: RotationState; position: { index: number; count: number } } | null {
  const on = activeSlides(playlist, now);
  if (on.length === 0) return null;
  const onIds = new Set(on.map((s) => s.id));
  const slides = playlist.slides;
  const n = slides.length;
  const at = state.lastSlideId ? slides.findIndex((s) => s.id === state.lastSlideId) : -1;
  // Where to look first, then keep going in `dir` (wrapping) until a slide that's on.
  let start: number;
  if (at >= 0) {
    // From a slide, move one; from the weather or "coming soon", "previous" is that same slide.
    start = state.lastKind === "slide" || dir === 1 ? at + dir : at;
  } else if (state.lastSlideId) {
    // The last slide shown was deleted: the ones after it moved up into its place.
    const gap = Math.min(state.lastIndex, n);
    start = dir === 1 ? gap : gap - 1;
  } else {
    // Nothing shown yet: the first slide, or (going back) the last.
    start = dir === 1 ? 0 : n - 1;
  }
  for (let k = 0; k < n; k++) {
    const i = (((start + dir * k) % n) + n) % n;
    const slide = slides[i];
    if (!onIds.has(slide.id)) continue;
    return {
      item: { kind: "slide", slide, durationMs: Math.max(MIN_MS, slide.durationSec * 1000) },
      // A manual move doesn't count toward "weather every N slides".
      state: { ...state, lastSlideId: slide.id, lastIndex: i, lastKind: "slide" },
      position: { index: on.findIndex((s) => s.id === slide.id) + 1, count: on.length },
    };
  }
  return null;
}
