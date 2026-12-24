// The HTTP app: public playlist and slide images, the admin API, the built client.
// Built by a function so tests can run it in-process with their own data dir and fakes.

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import express, { type Request, type Response } from "express";
import { sceneEtag, type SceneDocument } from "@bargames/sdk";
import type { BarGames } from "@bargames/sdk/server";
import { adminRouter, createAdminAuth, createJsonStore, log, serveSpa, type AdminAuth } from "@bargames/gamekit/server";
import { DEFAULT_NAME, type AdminState, type Location, type Playlist, type Units } from "@menu/shared";
import { playlistHours, venueFacts, venueHours, type VenueFacts } from "./bargames.js";
import { MAX_HEIGHT, MAX_UPLOAD_MB, MAX_WIDTH } from "./images.js";
import { MAX_SLIDES, MenuStore } from "./menuStore.js";
import { buildScene, sceneColors } from "./scene.js";
import { iconPng, SceneImages } from "./sceneImages.js";
import { geocode, WeatherService, type WeatherQuery } from "./weather.js";

export interface AppOptions {
  dataDir: string;
  bg: BarGames;
  adminPassword?: string;
  /** GAME_NAME env (standalone default name). */
  gameName?: string;
  clientDist?: string;
  /** Path prefix the page runs under (SDK 0.10.0), e.g. "/menu". Default: bg.basePath (BG_BASE_PATH / BASE_PATH). */
  basePath?: string;
  /** Outgoing HTTP (Open-Meteo); tests pass a fake. */
  fetch?: typeof fetch;
  /** How often to look for a changed scene while a TV draws it; tests make it shorter. */
  sceneWatchMs?: number;
}

export interface MenuApp {
  app: express.Express;
  store: MenuStore;
  auth: AdminAuth;
  weather: WeatherService;
  close(): void;
}

const serverTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

/** A TV drawing the scene asks at least this often (it refreshes every 15 s). */
const SCENE_IN_USE_MS = 2 * 60_000;
/** The first request waits this long for pictures still being made. */
const SCENE_WAIT_MS = 3_000;

/** Async route errors go to Express instead of becoming unhandled rejections. */
const safe =
  (fn: (req: Request, res: Response) => Promise<void>) =>
  (req: Request, res: Response, next: (err?: unknown) => void) =>
    void fn(req, res).catch(next);

export async function createApp(o: AppOptions): Promise<MenuApp> {
  const fetchFn = o.fetch ?? fetch;
  const bg = o.bg;
  const store = new MenuStore(o.dataDir);
  await store.init();
  const weather = new WeatherService(fetchFn);

  const auth = createAdminAuth({
    store: createJsonStore(o.dataDir),
    envPassword: o.adminPassword ?? "",
    saltFormat: "bytes",
    // Standalone behind Cloudflare a whole venue's Wi-Fi shares one public IP, so a per-IP
    // lockout would let any guest lock the staff out; the kit's global cap and delay still
    // slow guessing. On a box each device has its own address.
    failsAllowed: bg.connected ? undefined : Number.POSITIVE_INFINITY,
    // On a box the venue box's admin password also opens this admin, even before the menu
    // has a password of its own (SDK 0.8.0). The box limits guesses; off a box it's false.
    venuePassword: (pw, ip) => bg.checkVenuePassword(pw, ip),
    // Kit 0.5.1: on a box the box's password takes over: status says venueLogin, and
    // setup (claiming a separate menu password) is refused unless the box vouches for staff.
    onBox: bg.connected,
  });
  await auth.init();

  // The client build the server is serving: a TV left on for days reloads when it changes.
  const indexHtml = o.clientDist ? path.join(o.clientDist, "index.html") : "";
  const hasClient = !!indexHtml && existsSync(indexHtml);
  const build = hasClient ? createHash("sha1").update(readFileSync(indexHtml)).digest("hex").slice(0, 12) : "dev";

  /** Location, units and time zone after settings, then the venue's, then defaults. */
  async function effective(venue: VenueFacts | null) {
    const s = store.getSettings();
    const location: Location | null = s.weather.location ?? venue?.location ?? null;
    const units: Units = s.weather.units !== "auto" ? s.weather.units : (venue?.units ?? "imperial");
    const explicitTz = s.timezone || venue?.timezone || "";
    const query: WeatherQuery | null = location ? { location, units, timezone: explicitTz } : null;
    return { location, units, explicitTz, query };
  }

  const displayName = (venue: VenueFacts | null) => venue?.name ?? (store.getSettings().name || o.gameName || DEFAULT_NAME);

  async function playlist(): Promise<Playlist> {
    const venue = await venueFacts(bg);
    const s = store.getSettings();
    const eff = await effective(venue);
    // Fetched for the weather slide, or for the clock's weather readout (either can be on alone).
    const data = (s.weather.enabled || s.overlay.weather) && eff.query ? await weather.get(eff.query) : null;
    const timezone = eff.explicitTz || data?.timezone || serverTimeZone();
    const o = s.overlay;
    const overlayWeather = o.weather && data ? { now: data.now, units: data.units } : null;
    const body: Omit<Playlist, "version" | "serverTime"> = {
      build,
      name: displayName(venue),
      slides: store
        .getSlides()
        .filter((sl) => !sl.hidden)
        .map((sl) => ({
          id: sl.id,
          url: `/slides/${sl.file}`,
          width: sl.width,
          height: sl.height,
          title: sl.title,
          durationSec: sl.durationSec ?? s.defaultDurationSec,
          schedule: sl.schedule,
          transition: sl.transition ?? s.transition,
          hours: sl.hours,
        })),
      defaultDurationSec: s.defaultDurationSec,
      transition: s.transition,
      timezone,
      hours: playlistHours(await venueHours(bg)),
      overlay: o.time || o.date || overlayWeather ? { time: o.time, date: o.date, position: o.position, hour24: o.hour24, weather: overlayWeather } : null,
      weather: data && s.weather.enabled
        ? { mode: s.weather.mode, every: s.weather.every, durationSec: s.weather.durationSec, forecast: s.weather.forecast, data }
        : null,
    };
    const version = createHash("sha1").update(JSON.stringify(body)).digest("hex").slice(0, 16);
    return { ...body, version, serverTime: Date.now() };
  }

  // ----------------------------------------------------------------- scene
  // The TV view for TVs with no browser (SDK 0.35.0, the Roku app): the same playlist as JSON.
  const sceneImages = new SceneImages(o.dataDir, store.slidesDir);

  async function scene(): Promise<SceneDocument> {
    const venue = await venueFacts(bg);
    const p = await playlist();
    const files = p.slides.map((s) => s.url.slice("/slides/".length));
    // Pictures not ready in time join at the next fetch; the watcher below says when.
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([sceneImages.prepare(files), new Promise((r) => (timer = setTimeout(r, SCENE_WAIT_MS)))]);
    clearTimeout(timer);
    const pictures = new Map<string, string>();
    p.slides.forEach((s, i) => {
      const url = sceneImages.url(files[i]);
      if (url) pictures.set(s.id, url);
    });
    return buildScene({ playlist: p, colors: sceneColors(venue?.colors), playUrl: venue?.playUrl ?? undefined, pictures, now: Date.now() });
  }

  // While a TV draws the scene, tell the box as soon as it changes (a staff edit, a schedule
  // or closing time, new weather), so the TV fetches then and not at its next refresh.
  let sceneAskedAt = -Infinity;
  let sceneTag = "";
  let checking = false;
  async function checkScene() {
    if (checking || Date.now() - sceneAskedAt > SCENE_IN_USE_MS) return;
    checking = true;
    try {
      const tag = sceneEtag(await scene());
      if (tag === sceneTag) return;
      sceneTag = tag;
      await bg.sceneChanged();
    } catch (err) {
      log.warn("scene", "couldn't check for changes", { err: String(err) });
    } finally {
      checking = false;
    }
  }
  const watcher = bg.connected ? setInterval(() => void checkScene(), o.sceneWatchMs ?? 5_000) : undefined;
  watcher?.unref();
  const tidyPictures = () => {
    void sceneImages.prune(() => store.getSlides().map((s) => s.file));
    // On a box, have the pictures ready before a TV asks. Standalone nobody draws scenes.
    if (bg.connected) void sceneImages.prepare(store.getSlides().filter((s) => !s.hidden).map((s) => s.file));
  };
  tidyPictures();
  store.onChange = () => {
    tidyPictures();
    if (bg.connected) void checkScene();
  };

  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", false);

  // Bar Games: /__bargames/* (venue.json, theme.css, status). Before the SPA catch-all.
  app.use(bg.middleware());

  app.get("/health", (_req, res) => {
    res.json({ ok: true, slides: store.getSlides().length });
  });

  app.get(
    "/api/config",
    safe(async (_req, res) => {
      res.set("Cache-Control", "no-cache");
      res.json({ gameName: displayName(await venueFacts(bg)) });
    }),
  );

  // TVs poll this every few seconds; an unchanged playlist costs a 304.
  app.get(
    "/api/playlist",
    safe(async (req, res) => {
      const p = await playlist();
      const etag = `W/"${p.version}"`;
      res.set("Cache-Control", "no-cache");
      res.set("ETag", etag);
      if (req.get("if-none-match") === etag) return void res.status(304).end();
      res.json(p);
    }),
  );

  // No sign-in and no redirect: the TV sends only the box's screen cookie. The menu is the
  // same on every TV, so which one asks doesn't matter.
  app.get(
    "/tv.json",
    safe(async (req, res) => {
      const doc = await scene();
      // Only the first TV sets the tag: later changes are for the watcher to announce, or a
      // second TV would miss the one the first happened to fetch.
      if (Date.now() - sceneAskedAt > SCENE_IN_USE_MS) sceneTag = sceneEtag(doc);
      sceneAskedAt = Date.now();
      bg.sendScene(req, res, doc);
    }),
  );
  app.get(
    "/scene-icons/:name",
    safe(async (req, res) => {
      const png = await iconPng(String(req.params.name));
      if (!png) return void res.status(404).end();
      res.set("Cache-Control", "public, max-age=86400");
      res.type("png").send(png);
    }),
  );

  // Slide images: named by a random id per upload, so they never change and cache forever.
  app.use(
    "/slides",
    express.static(store.slidesDir, {
      immutable: true,
      maxAge: "365d",
      index: false,
      dotfiles: "ignore",
      fallthrough: false,
      setHeaders: (res) => res.set("X-Content-Type-Options", "nosniff"),
    }),
  );

  // Copies of slides a scene TV can't load as they are (sceneImages.ts).
  app.use("/scene-slides", express.static(sceneImages.dir, { immutable: true, maxAge: "365d", index: false, dotfiles: "ignore", fallthrough: false, setHeaders: (res) => res.set("X-Content-Type-Options", "nosniff") }));

  // ----------------------------------------------------------------- admin
  // Staff signed in to the venue box's admin get a session without the password (SDK 0.7.0).
  // isStaff trusts the gateway's headers only on a box, so standalone it's always false.
  const admin = adminRouter({ auth, clientIp: (req) => bg.clientIp(req), trusted: (req) => bg.isStaff(req) });

  admin.get(
    "/state",
    safe(async (_req, res) => {
      const venue = await venueFacts(bg);
      const eff = await effective(venue);
      const st = store.getSettings();
      const wanted = st.weather.enabled || st.overlay.weather;
      const data = wanted && eff.query ? await weather.get(eff.query) : null;
      const body: AdminState = {
        slides: store.getSlides(),
        settings: store.getSettings(),
        venue: venue ? { location: venue.location, timezone: venue.timezone, units: venue.units } : null,
        effective: { timezone: eff.explicitTz || data?.timezone || serverTimeZone(), units: eff.units, location: eff.location },
        weatherStatus: wanted ? weather.status(eff.query) : { ok: false, message: "Weather is off.", fetchedAt: null },
        hours: await venueHours(bg),
        limits: { maxUploadMb: MAX_UPLOAD_MB, maxSlides: MAX_SLIDES, maxWidth: MAX_WIDTH, maxHeight: MAX_HEIGHT },
      };
      res.json(body);
    }),
  );

  const rawImage = express.raw({ type: () => true, limit: `${MAX_UPLOAD_MB}mb` });
  admin.post(
    "/slides",
    (req, res, next) =>
      rawImage(req, res, (err?: unknown) => {
        if (!err) return next();
        const tooBig = (err as { type?: string }).type === "entity.too.large";
        res.status(tooBig ? 413 : 400).json({ ok: false, error: tooBig ? `That file is over ${MAX_UPLOAD_MB} MB.` : "The upload didn't arrive in one piece. Try again." });
      }),
    safe(async (req, res) => {
      const body = req.body;
      if (!Buffer.isBuffer(body) || body.length === 0) return void res.status(400).json({ ok: false, error: "No image in the upload." });
      let title = "";
      try {
        title = decodeURIComponent(req.get("x-filename") ?? "");
      } catch {
        /* a malformed name just isn't used */
      }
      title = title.replace(/\.[a-z0-9]{2,5}$/i, "").replace(/[_-]+/g, " ");
      const r = await store.addSlide(body, title);
      if (!r.ok) return void res.status(r.status ?? 400).json(r);
      res.json(r);
    }),
  );

  admin.patch(
    "/slides/:id",
    safe(async (req, res) => {
      const r = await store.updateSlide(String(req.params.id), req.body);
      res.status(r.ok ? 200 : (r.status ?? 400)).json(r);
    }),
  );

  admin.delete(
    "/slides/:id",
    safe(async (req, res) => {
      const r = await store.deleteSlide(String(req.params.id));
      res.status(r.ok ? 200 : (r.status ?? 400)).json(r);
    }),
  );

  admin.put(
    "/order",
    safe(async (req, res) => {
      const r = await store.reorder(req.body?.ids);
      res.status(r.ok ? 200 : (r.status ?? 400)).json(r);
    }),
  );

  admin.put(
    "/settings",
    safe(async (req, res) => {
      const r = await store.updateSettings(req.body);
      if (r.ok) log.info("admin", "settings saved");
      res.status(r.ok ? 200 : 400).json(r);
    }),
  );

  admin.get(
    "/geocode",
    safe(async (req, res) => {
      const q = String(req.query.q ?? "").trim();
      if (q.length < 2 || q.length > 80) return void res.status(400).json({ ok: false, error: "Type a town or city." });
      try {
        res.json({ ok: true, results: await geocode(q, fetchFn) });
      } catch (err) {
        log.warn("weather", "place search failed", { err: String(err) });
        res.status(502).json({ ok: false, error: "The place search isn't answering. Enter latitude and longitude instead." });
      }
    }),
  );

  app.use("/api/admin", admin);
  app.use("/api", (_req, res) => void res.status(404).json({ ok: false, error: "Not found." }));

  // ----------------------------------------------------------------- client
  if (hasClient && o.clientDist) {
    // index.html gets the prefix injected (<meta name="bargames-base"> + <base href>), so the
    // client finds "/menu/api/..." and "/menu/slides/..." behind a proxy that strips "/menu".
    // At the root (no prefix) the HTML goes out untouched.
    serveSpa(app, { dist: o.clientDist, basePath: o.basePath ?? bg.basePath });
  } else {
    log.warn("boot", "client build not found; serving the API only", { path: o.clientDist });
  }

  app.use((err: unknown, _req: Request, res: Response, _next: (e?: unknown) => void) => {
    const status = (err as { status?: number; statusCode?: number }).status ?? (err as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) log.error("http", "request failed", { err: String(err) });
    if (!res.headersSent) res.status(status).json({ ok: false, error: status === 404 ? "Not found." : "Something went wrong." });
  });

  return {
    app,
    store,
    auth,
    weather,
    close: () => {
      clearInterval(watcher);
      auth.close();
    },
  };
}
