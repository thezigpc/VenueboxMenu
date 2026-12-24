// The TV view as a scene (SDK 0.35.0): JSON a TV with no browser draws itself (the Venuebox
// Roku app). It mirrors /tv (client/src/pages/TvPage.tsx, .wx-* in index.css), and is laid out
// on 1920x1080. See BARGAMES.md, "Native scene", for what a scene can't show.

import { isHexColor, mixHex, sceneQr, type SceneDocument, type SceneItem, type SceneSlide } from "@bargames/sdk";
import { dayLabel, describeWeather, hourLabel, loopItems, type Playlist, type Weather } from "@menu/shared";
import { iconUrl } from "./sceneImages.js";

const MAX_SLIDES = 60;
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
    { type: "rect", x, y, w: QR.w, h: QR.h, color: "#000000a8" },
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

/** The corner readout: the date and the weather. The time isn't here: a scene has no clock. */
function cornerItems(p: Playlist, now: number, hasQr: boolean): SceneItem[] {
  const o = p.overlay;
  if (!o) return [];
  const date = o.date ? dateText(now, p.timezone) : "";
  const wx = o.weather;
  if (!date && !wx) return [];
  const w = date ? 480 : 220;
  const h = 24 + (date ? 40 : 0) + (wx ? 58 : 0);
  const right = o.position.endsWith("right");
  const x = right ? 1920 - MARGIN - w : MARGIN;
  // Bottom right is the QR code's corner: the readout stacks above it, as on /tv.
  const y = o.position.startsWith("top") ? MARGIN : 1080 - MARGIN - h - (right && hasQr ? QR.h + 16 : 0);
  const items: SceneItem[] = [{ type: "rect", x, y, w, h, color: "#000000cc" }];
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
    { type: "text", text: w.label || "Weather", x: left, y: 118, w: 1300, size: 48, bold: true, color: muted },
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
      { type: "rect", x, y: 706, w: colW, h: 320, color: panel },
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
    { type: "text", text: name, x: 160, y: 390, w: 1600, size: 97, bold: true, align: "center", color: c.text },
    { type: "rect", x: 884, y: 542, w: 152, h: 6, color: c.primary },
    { type: "text", text: "Menu coming soon", x: 160, y: 582, w: 1600, size: 54, align: "center", color: mixHex(c.background, c.text, 0.62) },
  ],
});

/** What /tv shows now, as a scene document. */
export function buildScene({ playlist: p, colors: c, playUrl, pictures, now }: SceneInput): SceneDocument {
  const hasQr = !!playUrl;
  const items = loopItems({ ...p, slides: p.slides.filter((s) => pictures.has(s.id)) }, now, MAX_SLIDES);
  const corner = cornerItems(p, now, hasQr);
  const slides = items.map((it): SceneSlide => {
    const seconds = Math.min(3600, Math.max(3, Math.round(it.durationMs / 1000)));
    // The weather slide says it all already, so the corner readout sits on the others.
    if (it.kind === "weather" && p.weather) return { seconds, ...weatherSlide(p.weather.data, p.weather.forecast, c, hasQr) };
    if (it.kind === "slide") return { seconds, items: [{ type: "image", url: pictures.get(it.slide.id)!, x: 0, y: 0, w: 1920, h: 1080, fit: "contain" }, ...corner] };
    const empty = comingSoon(p.name, c);
    return { seconds, items: [...empty.items, ...corner] };
  });
  return {
    v: 1,
    refresh: 15,
    transition: p.transition === "none" ? "none" : "fade",
    background: c.background,
    ...(playUrl ? { overlay: qrItems(playUrl) } : {}),
    slides,
  };
}
