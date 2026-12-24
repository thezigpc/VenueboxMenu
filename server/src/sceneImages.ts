// Pictures for TVs that draw a scene (SDK 0.35.0; a Roku): PNG or JPEG only, at most
// 1920x1080 and about 1 MB. A slide that already fits is served as it is. Anything else (WebP,
// a heavy PNG, a hand-placed 4K photo) gets a copy in DATA_DIR/scene/, made once. The slide
// itself is never touched: browsers keep the original.

import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { log } from "@bargames/gamekit/server";
import { WEATHER_ICONS, weatherIconBody, type WeatherIcon } from "@menu/shared";
import { MAX_HEIGHT, MAX_WIDTH } from "./images.js";

/** A little under the contract's "about 1 MB". */
export const MAX_SCENE_BYTES = 1_000_000;
const RETRY_MS = 60_000;

/** True when a TV with no browser can load the file as it is. */
async function fitsAsIs(data: Buffer): Promise<boolean> {
  if (data.length > MAX_SCENE_BYTES) return false;
  const m = await sharp(data).metadata();
  if (!m.width || !m.height || m.width > MAX_WIDTH || m.height > MAX_HEIGHT || (m.orientation ?? 1) !== 1) return false;
  // Progressive JPEGs, CMYK and 16-bit PNGs are the kinds simple TV decoders trip on.
  if (m.isProgressive || m.space !== "srgb" || m.depth !== "uchar") return false;
  return m.format === "jpeg" || m.format === "png";
}

/** A PNG or JPEG copy that fits. Transparent pictures stay PNG, so the venue's background shows. */
export async function sceneCopy(data: Buffer): Promise<{ data: Buffer; ext: "jpg" | "png" }> {
  const { isOpaque } = await sharp(data).stats();
  let out = data;
  for (const scale of [1, 0.75, 0.5]) {
    const base = () =>
      sharp(data)
        .rotate()
        .resize({ width: Math.round(MAX_WIDTH * scale), height: Math.round(MAX_HEIGHT * scale), fit: "inside", withoutEnlargement: true })
        .toColorspace("srgb");
    if (!isOpaque) {
      out = await base().png({ palette: true, compressionLevel: 9 }).toBuffer();
      if (out.length <= MAX_SCENE_BYTES) break;
      continue;
    }
    for (const quality of [88, 78, 65]) {
      out = await base().flatten().jpeg({ quality, progressive: false }).toBuffer();
      if (out.length <= MAX_SCENE_BYTES) return { data: out, ext: "jpg" };
    }
  }
  return { data: out, ext: isOpaque ? "jpg" : "png" };
}

export class SceneImages {
  readonly dir: string;
  /** Slide file → its link relative to /tv.json, once known. */
  private readonly ready = new Map<string, string>();
  private readonly failedAt = new Map<string, number>();
  private readonly pending = new Map<string, Promise<void>>();
  /** One picture at a time: a box gives the container 256 MB. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    dataDir: string,
    private readonly slidesDir: string,
  ) {
    this.dir = path.join(dataDir, "scene");
  }

  /** The picture's link relative to /tv.json, or null while it isn't ready (or can't be read). */
  url(file: string): string | null {
    return this.ready.get(file) ?? null;
  }

  /** Gets these slides' pictures ready. Resolves when each is ready or has failed. */
  async prepare(files: readonly string[]): Promise<void> {
    await Promise.all(files.map((f) => this.one(f)));
  }

  private one(file: string): Promise<void> {
    if (this.ready.has(file) || Date.now() - (this.failedAt.get(file) ?? -Infinity) < RETRY_MS) return Promise.resolve();
    let p = this.pending.get(file);
    if (!p) {
      p = this.queue.then(() => this.make(file)).finally(() => this.pending.delete(file));
      this.queue = p;
      this.pending.set(file, p);
    }
    return p;
  }

  private async make(file: string): Promise<void> {
    try {
      for (const ext of ["jpg", "png"]) {
        if (await stat(path.join(this.dir, `${file}.${ext}`)).catch(() => null)) {
          this.ready.set(file, `scene-slides/${encodeURIComponent(file)}.${ext}`);
          return;
        }
      }
      const data = await readFile(path.join(this.slidesDir, file));
      if (await fitsAsIs(data)) {
        this.ready.set(file, `slides/${encodeURIComponent(file)}`);
        return;
      }
      const copy = await sceneCopy(data);
      const name = `${file}.${copy.ext}`;
      await mkdir(this.dir, { recursive: true });
      const tmp = path.join(this.dir, `.${name}.${process.pid}.tmp`);
      await writeFile(tmp, copy.data);
      await rename(tmp, path.join(this.dir, name));
      this.ready.set(file, `scene-slides/${encodeURIComponent(name)}`);
      log.info("scene", "picture made", { file, from: data.length, to: copy.data.length });
    } catch (err) {
      // Like /tv, which skips a slide whose image won't load.
      this.failedAt.set(file, Date.now());
      log.warn("scene", "picture can't be used", { file, err: String(err) });
    }
  }

  /** Removes copies of slides that are gone. Queued, so it never meets one being made. */
  prune(current: () => readonly string[]): Promise<void> {
    const p = this.queue.then(() => this.removeOthers(current()));
    this.queue = p;
    return p;
  }

  private async removeOthers(files: readonly string[]): Promise<void> {
    const keep = new Set(files.flatMap((f) => [`${f}.jpg`, `${f}.png`]));
    for (const f of this.ready.keys()) if (!files.includes(f)) this.ready.delete(f);
    for (const name of await readdir(this.dir).catch(() => [] as string[])) {
      if (!keep.has(name) && !name.startsWith(".")) await unlink(path.join(this.dir, name)).catch(() => undefined);
    }
  }
}

/** Sizes the scene draws a weather icon at. */
export const ICON_SIZES = [280, 108, 54] as const;
export type IconSize = (typeof ICON_SIZES)[number];

export const iconUrl = (icon: WeatherIcon, isDay: boolean, size: IconSize) => `scene-icons/${icon}-${isDay ? "day" : "night"}-${size}.png`;

const icons = new Map<string, Promise<Buffer>>();

/** The PNG for a name from iconUrl(), or null for any other name. */
export function iconPng(name: string): Promise<Buffer> | null {
  const m = /^([a-z]+)-(day|night)-(\d+)\.png$/.exec(name);
  const icon = WEATHER_ICONS.find((i) => i === m?.[1]);
  const size = ICON_SIZES.find((s) => s === Number(m?.[3]));
  if (!m || !icon || !size) return null;
  let png = icons.get(name);
  if (!png) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 64 64">${weatherIconBody(icon, m[2] === "day")}</svg>`;
    png = sharp(Buffer.from(svg)).png().toBuffer();
    icons.set(name, png);
  }
  return png;
}
