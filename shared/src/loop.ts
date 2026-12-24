// The TV's rotation written out as one fixed list that repeats, for TVs that draw a scene
// (a Roku). "Weather every N minutes" goes out as a slide with its own timer (SDK 0.36.0);
// "every N slides" is written into the list.

import { activeSlides, initialRotation, nextItem, type ShowItem } from "./rotation.js";
import type { Playlist, PublicSlide } from "./types.js";

/** A slide longer than this is written as several of the same. */
const MAX_ITEM_MS = 3600_000;

/** Older TV apps (scene level 1) read only this many slides. */
export const OLDER_TV_SLIDES = 60;

/** `every`: not part of the loop; shown when this many minutes have passed. */
export type LoopItem = ShowItem & { every?: number };

const same = (a: ShowItem, b: ShowItem) => a.kind === b.kind && (a.kind !== "slide" || (b.kind === "slide" && a.slide.id === b.slide.id));

/**
 * What /tv shows from `now`, as at most `max` items to loop. With the weather every N slides
 * it runs the same rotation (`nextItem`) until it comes round to the start. When that takes
 * more than `max` items, the list holds as many whole passes of the menu as fit and the
 * weather comes a little early or late. Beyond `max` slides the rest are left out.
 */
export function loopItems(playlist: Pick<Playlist, "slides" | "timezone" | "hours" | "weather" | "defaultDurationSec">, now: number, max: number): LoopItem[] {
  const w = playlist.weather;
  // Which slides are on is decided once, now: the list is made again when that changes.
  const slides = activeSlides(playlist, now)
    .slice(0, w ? max - 1 : max)
    .map((s) => ({ ...s, schedule: null, hours: null }));
  if (w?.mode === "minutes") return timedWeather(slides, w, playlist.defaultDurationSec);
  const p = { slides, timezone: playlist.timezone, hours: null, weather: w, defaultDurationSec: playlist.defaultDurationSec };

  const out: ShowItem[] = [];
  /** The longest whole number of passes so far with the weather in it. */
  let best: ShowItem[] | null = null;
  let onePass: ShowItem[] | null = null;
  let t = 0;
  let state = initialRotation(0);
  for (let step = 0; step < 20_000; step++) {
    const r = nextItem(state, p, t);
    state = r.state;
    t += r.item.durationMs;
    const last = out[out.length - 1];
    if (last && same(last, r.item) && last.durationMs + r.item.durationMs <= MAX_ITEM_MS) {
      out[out.length - 1] = { ...last, durationMs: last.durationMs + r.item.durationMs };
    } else out.push(r.item);
    if (out.length > max) break;
    const passDone = slides.length === 0 || state.lastIndex === slides.length - 1;
    if (!passDone) continue;
    if (!w || r.item.kind === "weather") return out; // back where it started
    onePass ??= [...out];
    if (out.some((i) => i.kind === "weather")) best = [...out];
  }
  if (best) return best;
  const wx: ShowItem = { kind: "weather", durationMs: w!.durationSec * 1000 };
  if (onePass) {
    const pass = onePass;
    return [...Array.from({ length: Math.max(1, Math.floor((max - 1) / pass.length)) }, () => pass).flat(), wx];
  }
  // A long menu with the weather so often that not even one pass fits: one pass, with the
  // weather spread through it as often as there's room for.
  const every = Math.ceil(slides.length / (max - slides.length));
  return slides.flatMap((s, i): ShowItem[] => {
    const item: ShowItem = { kind: "slide", slide: s, durationMs: s.durationSec * 1000 };
    return (i + 1) % every === 0 || i === slides.length - 1 ? [item, wx] : [item];
  });
}

/**
 * The menu to loop, and the weather on its own timer. An older TV app doesn't know the timer
 * and plays the weather in its place in the list, so the menu is written out as many times as
 * go into the interval: the weather then comes about as often there too.
 */
function timedWeather(slides: PublicSlide[], w: NonNullable<Playlist["weather"]>, defaultDurationSec: number): LoopItem[] {
  const wx: LoopItem = { kind: "weather", durationMs: w.durationSec * 1000, every: w.every };
  const betweenMs = Math.max(0, w.every * 60_000 - wx.durationMs);
  // One thing to show stays up until the weather.
  if (slides.length <= 1) {
    const durationMs = Math.min(MAX_ITEM_MS, Math.max(betweenMs, (slides[0]?.durationSec ?? defaultDurationSec) * 1000));
    return [slides[0] ? { kind: "slide", slide: slides[0], durationMs } : { kind: "empty", durationMs }, wx];
  }
  const pass = slides.map((slide): LoopItem => ({ kind: "slide", slide, durationMs: slide.durationSec * 1000 }));
  const passMs = pass.reduce((ms, i) => ms + i.durationMs, 0);
  const passes = Math.max(1, Math.min(Math.round(betweenMs / passMs), Math.floor((OLDER_TV_SLIDES - 1) / pass.length)));
  const out = Array.from({ length: passes }, () => pass).flat();
  // Its place only matters to an older app, which must find it among the slides it reads.
  out.splice(OLDER_TV_SLIDES - 1, 0, wx);
  return out;
}
