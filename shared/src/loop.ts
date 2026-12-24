// The TV's rotation written out as one fixed list that repeats, for TVs that draw a scene
// (a Roku): they loop a list of slides and can't work out "weather every 10 minutes".

import { activeSlides, initialRotation, nextItem, type ShowItem } from "./rotation.js";
import type { Playlist } from "./types.js";

/** A slide longer than this is written as several of the same. */
const MAX_ITEM_MS = 3600_000;

const same = (a: ShowItem, b: ShowItem) => a.kind === b.kind && (a.kind !== "slide" || (b.kind === "slide" && a.slide.id === b.slide.id));

/**
 * What /tv shows from `now`, as at most `max` items to loop. It runs the same rotation
 * (`nextItem`) until it comes round to the start. When that takes more than `max` items (a
 * long weather interval), the list holds as many whole passes of the menu as fit and the
 * weather comes a little early or late. Beyond `max` slides the rest are left out.
 */
export function loopItems(playlist: Pick<Playlist, "slides" | "timezone" | "hours" | "weather" | "defaultDurationSec">, now: number, max: number): ShowItem[] {
  const w = playlist.weather;
  // Which slides are on is decided once, now: the list is made again when that changes.
  const slides = activeSlides(playlist, now)
    .slice(0, w ? max - 1 : max)
    .map((s) => ({ ...s, schedule: null, hours: null }));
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
