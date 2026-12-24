// The weather icons as SVG markup, on a 64x64 grid. The pages inline them; the server turns
// them into PNGs for TVs that draw a scene (a Roku has no SVG).

import type { WeatherIcon } from "./weatherCodes.js";

const SUN = "#f6c344";
const CLOUD = "#d9dee6";
const CLOUD_DARK = "#9aa5b4";
const RAIN = "#5fa8f0";

const r2 = (n: number) => Math.round(n * 100) / 100;

function sun(cx = 32, cy = 32, r = 11): string {
  const rays = Array.from({ length: 8 }, (_, i) => {
    const a = (i * Math.PI) / 4;
    const at = (d: number) => [r2(cx + Math.cos(a) * d), r2(cy + Math.sin(a) * d)];
    const [x1, y1] = at(r + 5);
    const [x2, y2] = at(r + 10);
    return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${SUN}" stroke-width="3.5" stroke-linecap="round"/>`;
  });
  return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${SUN}"/>${rays.join("")}`;
}

const moon = (cx = 30, cy = 30) =>
  `<path d="M${cx + 8} ${cy - 16} A18 18 0 1 0 ${cx + 16} ${cy + 10} A14 14 0 0 1 ${cx + 8} ${cy - 16} Z" fill="#e8e3c8"/>`;

const cloud = (dy: number, dark = false) =>
  `<path d="M18 50 h30 a11 11 0 0 0 0 -22 a15 15 0 0 0 -28 -4 a10 10 0 0 0 -2 26 z" transform="translate(0 ${dy})" fill="${dark ? CLOUD_DARK : CLOUD}"/>`;

const drops = (xs: number[]) =>
  xs.map((x) => `<line x1="${x}" y1="52" x2="${x - 3}" y2="60" stroke="${RAIN}" stroke-width="3.5" stroke-linecap="round"/>`).join("");

const flakes = (xs: number[]) => xs.map((x) => `<circle cx="${x}" cy="56" r="3" fill="#ffffff"/>`).join("");

export const WEATHER_ICONS: readonly WeatherIcon[] = ["clear", "partly", "cloudy", "fog", "drizzle", "rain", "snow", "storm"];

/** What goes inside `<svg viewBox="0 0 64 64">`. */
export function weatherIconBody(icon: WeatherIcon, isDay = true): string {
  switch (icon) {
    case "clear":
      return isDay ? sun() : moon();
    case "partly":
      return (isDay ? sun(24, 22, 9) : moon(18, 16)) + cloud(6);
    case "cloudy":
      return cloud(-2);
    case "fog":
      return `<g stroke="${CLOUD}" stroke-width="4" stroke-linecap="round"><line x1="12" y1="24" x2="52" y2="24"/><line x1="8" y1="34" x2="48" y2="34"/><line x1="16" y1="44" x2="56" y2="44"/></g>`;
    case "drizzle":
      return cloud(-6) + drops([26, 40]);
    case "rain":
      return cloud(-6, true) + drops([22, 33, 44]);
    case "snow":
      return cloud(-6) + flakes([22, 33, 44]);
    case "storm":
      return cloud(-8, true) + `<path d="M34 42 l-8 12 h7 l-4 10 l11 -14 h-7 l4 -8 z" fill="${SUN}"/>`;
  }
}
