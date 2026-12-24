// The TV view as a scene (SDK 0.36.0): JSON a TV with no browser draws itself (the Venuebox
// Roku app). It mirrors /tv (client/src/pages/TvPage.tsx, .wx-* in index.css), and is laid out
// on 1920x1080. See BARGAMES.md, "Native scene", for what a scene can't show. Older Roku apps
// skip what level 2 added (clock, timed slides, rounded corners), so it must look right without.

import { isHexColor, mixHex, SCENE_MAX_BYTES, SCENE_MAX_SLIDES, sceneClockNow, sceneQr, sceneText, type SceneDocument, type SceneItem, type SceneSlide } from "@bargames/sdk";
import { activeSlides, dayLabel, describeWeather, hourLabel, loopItems, OLDER_TV_SLIDES, type LoopItem, type Playlist, type Weather } from "@menu/shared";
import { iconUrl } from "./sceneImages.js";

/** With the box or network away, the TV keeps the last menu this long (then its status screen). */
const OFFLINE_SEC = 4 * 3600;
const MARGIN = 54;
const QR = { w: 400, h: 180 };

export interface SceneColors {
  background: string;
  surface: string;
  text: string;
  primary: string;
  accent: string;
}

/** The module's own look (:root in client/src/index.css), for colors the venue doesn't set. */
const OWN: SceneColors = { background: "#15110e", surface: "#241d18", text: "#f5ede3", primary: "#e3a44f", accent: "#79c3ad" };

/** Only plain hex colors work in a scene. */
export function sceneColors(c: Partial<SceneColors> | null | undefined): SceneColors {
  const pick = (k: keyof SceneColors) => (isHexColor(c?.[k]) ? (c![k] as string) : OWN[k]);
  return { background: pick("background"), surface: pick("surface"), text: pick("text"), primary: pick("primary"), accent: pick("accent") };
}

export interface SceneInput {
  playlist: Playlist;
  colors: SceneColors;
  /** The venue's games page for the QR code; undefined: no code. */
  playUrl?: string;
  /** Slide id → its picture's link; a slide without one is left out. */
  pictures: ReadonlyMap<string, string>;
  now: number;
}

function qrItems(url: string): SceneItem[] {
  const x = 1920 - MARGIN - QR.w;
  const y = 1080 - MARGIN - QR.h;
  return [
    { type: "rect", x, y, w: QR.w, h: QR.h, color: "#000000a8", radius: 13 },
    sceneQr(url, { x: x + 14, y: y + 14, size: 152 }),
    { type: "text", text: "Games & menu on your phone", x: x + 184, y: y + 38, w: 202, size: 28, bold: true, lines: 3, color: "#ffffff" },
  ];
}

function dateText(now: number, timeZone: string): string {
  const look = { weekday: "long", month: "long", day: "numeric" } as const;
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone, ...look }).format(now);
  } catch {
    return new Intl.DateTimeFormat("en-US", look).format(now); // a zone this server doesn't know
  }
}

const TIME = { w: 340, h: 88, gap: 8 };

/** The corner readout: the time in a box of its own, then the date and the weather. */
function cornerItems(p: Playlist, now: number, hasQr: boolean): SceneItem[] {
  const o = p.overlay;
  if (!o) return [];
  const date = o.date ? dateText(now, p.timezone) : "";
  const wx = o.weather;
  const time = o.time && !!sceneClockNow(p.timezone, now);
  const info = !!(date || wx);
  if (!time && !info) return [];
  const w = date ? 480 : 220;
  const h = info ? 24 + (date ? 40 : 0) + (wx ? 58 : 0) : 0;
  const timeH = time ? TIME.h + (info ? TIME.gap : 0) : 0;
  const right = o.position.endsWith("right");
  const x = right ? 1920 - MARGIN - w : MARGIN;
  // Bottom right is the QR code's corner: the readout stacks above it, as on /tv.
  const top0 = o.position.startsWith("top") ? MARGIN : 1080 - MARGIN - timeH - h - (right && hasQr ? QR.h + 16 : 0);
  const y = top0 + timeH;
  const items: SceneItem[] = [];
  if (time) {
    const tx = right ? 1920 - MARGIN - TIME.w : MARGIN;
    items.push(
      // Its box is a one-cell grid: an app too old for the clock skips both, not just the time.
      { type: "grid", x: tx, y: top0, w: TIME.w, h: TIME.h, rows: 1, cols: 1, cells: [""], fill: "#000000cc", radius: 13 },
      { type: "clock", zone: p.timezone, format: o.hour24 ? "H:mm" : "h:mm a", x: tx + 20, y: top0 + 7, w: TIME.w - 40, size: 62, bold: true, align: right ? "right" : "left", color: "#ffffff" },
    );
  }
  if (info) items.push({ type: "rect", x, y, w, h, color: "#000000cc", radius: 13 });
  if (date) items.push({ type: "text", text: date, x: x + 20, y: y + 14, w: w - 40, size: 30, bold: true, align: right ? "right" : "left", color: "#ffffff" });
  if (wx) {
    const top = y + 12 + (date ? 42 : 0);
    const left = right ? x + w - 200 : x + 20;
    items.push(
      { type: "image", url: iconUrl(describeWeather(wx.now.code).icon, wx.now.isDay, 54), x: left, y: top, w: 54, h: 54 },
      { type: "text", text: `${wx.now.temp}°${wx.units === "imperial" ? "F" : "C"}`, x: left + 64, y: top + 4, w: 130, size: 39, bold: true, color: "#ffffff" },
    );
  }
  return items;
}

function weatherSlide(w: Weather, forecast: "hours" | "days", c: SceneColors, hasQr: boolean): Omit<SceneSlide, "seconds"> {
  const background = mixHex(c.background, c.accent, 0.12);
  const muted = mixHex(background, c.text, 0.68);
  const panel = mixHex(background, c.surface, 0.8);
  const now = describeWeather(w.now.code);
  const today = w.days[0];
  const meta = [
    ...(today ? [`High ${today.high}°`, `Low ${today.low}°`] : []),
    `Feels like ${w.now.feelsLike}°`,
    `Wind ${w.now.wind} ${w.units === "imperial" ? "mph" : "km/h"}`,
  ].join("  ·  ");
  const left = 86;
  const items: SceneItem[] = [
    { type: "rect", x: 0, y: 0, w: 1920, h: 1080, color: background, colorTo: c.background },
    { type: "text", text: sceneText(w.label ?? "") || "Weather", x: left, y: 118, w: 1300, size: 48, bold: true, color: muted },
    { type: "image", url: iconUrl(now.icon, w.now.isDay, 280), x: left - 10, y: 182, w: 280, h: 280 },
    { type: "text", text: `${w.now.temp}°${w.units === "imperial" ? "F" : "C"}`, x: left + 310, y: 182, w: 1100, size: 230, bold: true, color: c.text },
    ...(now.text ? [{ type: "text", text: now.text, x: left, y: 478, w: 1300, size: 65, bold: true, color: c.text } as const] : []),
    { type: "text", text: meta, x: left, y: 572, w: 1748, size: 39, color: muted },
  ];
  const cols =
    forecast === "hours"
      ? w.hours.map((h) => ({ label: hourLabel(h.time), icon: describeWeather(h.code).icon, isDay: h.isDay, main: `${h.temp}°`, sub: h.precipChance ? `${h.precipChance}% rain` : "" }))
      : w.days.slice(1, 4).map((d) => ({ label: dayLabel(d.date, false), icon: describeWeather(d.code).icon, isDay: true, main: `${d.high}°`, sub: `${d.low}°` }));
  // The panels stop short of the QR code.
  const width = 1920 - 2 * left - (hasQr ? QR.w : 0);
  const gap = 22;
  const colW = Math.floor((width - gap * (cols.length - 1)) / Math.max(1, cols.length));
  cols.forEach((col, i) => {
    const x = left + i * (colW + gap);
    const line = (text: string, y: number, size: number, color: string, bold = false): SceneItem => ({ type: "text", text, x: x + 8, y, w: colW - 16, size, align: "center", color, bold });
    items.push(
      { type: "rect", x, y: 706, w: colW, h: 320, color: panel, radius: 17 },
      line(col.label, 726, 36, muted, true),
      { type: "image", url: iconUrl(col.icon, col.isDay, 108), x: x + Math.round((colW - 108) / 2), y: 776, w: 108, h: 108 },
      line(col.main, 888, 60, c.text, true),
      ...(col.sub ? [line(col.sub, 966, 32, muted)] : []),
    );
  });
  return { background, items };
}

const comingSoon = (name: string, c: SceneColors): Omit<SceneSlide, "seconds"> => ({
  items: [
    { type: "text", text: sceneText(name) || "Menu", x: 160, y: 390, w: 1600, size: 97, bold: true, align: "center", color: c.text },
    { type: "rect", x: 884, y: 542, w: 152, h: 6, color: c.primary },
    { type: "text", text: "Menu coming soon", x: 160, y: 582, w: 1600, size: 54, align: "center", color: mixHex(c.background, c.text, 0.62) },
  ],
});

/**
 * Where the TV draws captions and staff announcements: along the bottom, beside the QR code
 * and the corner readout instead of over them.
 */
function captionsBox(p: Playlist, corner: SceneItem[], hasQr: boolean): NonNullable<SceneDocument["captions"]> {
  const readout = Math.max(0, ...corner.map((i) => ("w" in i && i.w ? i.w : 0)));
  const at = p.overlay?.position;
  const left = MARGIN + (at === "bottom-left" && readout ? readout + 16 : 0);
  const right = 1920 - MARGIN - (hasQr ? QR.w + 16 : at === "bottom-right" && readout ? readout + 16 : 0);
  return { x: left, y: 1080 - MARGIN - 140, w: right - left, h: 140 };
}

/** What /tv shows now, as a scene document. */
export function buildScene(input: SceneInput): SceneDocument {
  const { playlist: p, pictures, now } = input;
  const menu = { ...p, slides: p.slides.filter((s) => pictures.has(s.id)) };
  const on = activeSlides(menu, now).length;
  // A menu an older app can read whole stays within what it reads. A bigger one may use all
  // the room there is, with fewer weather slides when the document would get too heavy.
  const limits = on < OLDER_TV_SLIDES ? [OLDER_TV_SLIDES] : [SCENE_MAX_SLIDES, on + 24, on + 12, on + 6, on + 1].filter((n) => n <= SCENE_MAX_SLIDES);
  let doc: SceneDocument;
  for (const max of limits) {
    doc = layOut(input, loopItems(menu, now, max));
    // The clocks grow a little on the way out (bg.sendScene).
    if (Buffer.byteLength(JSON.stringify(doc)) < SCENE_MAX_BYTES - 16_384) break;
  }
  return doc!;
}

function layOut({ playlist: p, colors: c, playUrl, pictures, now }: SceneInput, items: LoopItem[]): SceneDocument {
  const hasQr = !!playUrl;
  const corner = cornerItems(p, now, hasQr);
  const wx = p.weather && weatherSlide(p.weather.data, p.weather.forecast, c, hasQr);
  const seen = new Map<string, number>();
  /** Unique, and the same from one document to the next, so the TV keeps its place. */
  const idOf = (key: string) => {
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    return n === 1 ? key : `${key}-${n}`;
  };
  const slides = items.map((it): SceneSlide => {
    const seconds = Math.min(3600, Math.max(3, Math.round(it.durationMs / 1000)));
    // The weather slide says it all already, so the corner readout sits on the others.
    if (it.kind === "weather" && wx) return { id: idOf("weather"), seconds, ...(it.every ? { every: it.every } : {}), ...wx };
    if (it.kind === "slide") {
      return {
        id: idOf(it.slide.id),
        seconds,
        transition: it.slide.transition === "none" ? "none" : "fade",
        items: [{ type: "image", url: pictures.get(it.slide.id)!, x: 0, y: 0, w: 1920, h: 1080, fit: "contain", required: true }, ...corner],
      };
    }
    return { id: idOf("empty"), seconds, items: [...comingSoon(p.name, c).items, ...corner] };
  });
  return {
    v: 1,
    refresh: 15,
    transition: p.transition === "none" ? "none" : "fade",
    change: "fade",
    background: c.background,
    captions: captionsBox(p, corner, hasQr),
    // Pictures are named by a random id per upload, so a link always means the same picture.
    offline: { maxAge: OFFLINE_SEC },
    ...(playUrl ? { overlay: qrItems(playUrl) } : {}),
    slides,
  };
}
