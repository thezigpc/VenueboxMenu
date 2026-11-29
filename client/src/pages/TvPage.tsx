// /tv: the full-screen slideshow cast to the bar's TVs. It runs for days, and it must never
// show an error: it keeps the last good playlist through network blips, skips images that
// won't load, and reloads itself when the server is updated.
//
// Someone with the TV's remote (or a keyboard) can page through it: right/down/PageDown/next
// track/Enter go forward, left/up/PageUp/previous track go back. On a touch screen a tap on
// the right half goes forward and the left half back (a swipe works too). A manual move
// restarts that slide's timer, and only slides that are on now are visited.

import { useCallback, useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import { activeAnnouncement, bgUrl, getVenue, isOnBox, tableMode, type VenueContext } from "@bargames/sdk/client";
import { activeSlides, describeWeather, initialRotation, nextItem, stepSlide, type Playlist, type RotationState, type ShowItem, type Transition } from "@menu/shared";
import { useNow, usePlaylist } from "../usePlaylist";
import { useVenue } from "../useVenue";
import { WeatherIconSvg, WeatherSlide } from "../Weather";

interface Layer {
  key: number;
  item: ShowItem;
  /** The weather as it was when this layer went up (it may vanish from the playlist later). */
  weather: Playlist["weather"];
  /** How it comes in (null: no animation, e.g. the very first item). */
  transition: Transition | null;
}

/** Longest transition (fade through black), plus a margin, before the old layer goes. */
const FADE_MS = 1400;
const IMAGE_RETRY_MS = 60_000;

function preload(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    const img = new Image();
    const t = setTimeout(() => resolve(false), 15_000);
    img.onload = () => {
      clearTimeout(t);
      // decode() so the crossfade doesn't stutter on a big image.
      (img.decode ? img.decode().catch(() => undefined) : Promise.resolve()).then(() => resolve(true));
    };
    img.onerror = () => {
      clearTimeout(t);
      resolve(false);
    };
    img.src = url;
  });
}

const sameItem = (a: ShowItem | null, b: ShowItem) =>
  !!a && a.kind === b.kind && (b.kind !== "slide" || (a.kind === "slide" && a.slide.id === b.slide.id));

/** Where a manual move landed ("2 / 7"), shown for a moment. */
interface Position {
  index: number;
  count: number;
  /** Changes on every move, so the badge restarts its timer. */
  seq: number;
}

function useSlideshow(playlist: Playlist | null, clockOffset: number) {
  const [layers, setLayers] = useState<Layer[]>([]);
  const [position, setPosition] = useState<Position | null>(null);
  const pl = useRef(playlist);
  pl.current = playlist;
  const offset = useRef(clockOffset);
  offset.current = clockOffset;
  const rotation = useRef<RotationState | null>(null);
  const current = useRef<ShowItem | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const cleanup = useRef<ReturnType<typeof setTimeout>>();
  const failed = useRef(new Map<string, number>());
  const keySeq = useRef(0);
  const busy = useRef(false);
  const alive = useRef(true);

  /** Puts an item up (with its transition) and starts its timer. */
  const present = useCallback((picked: ShowItem, p: Playlist) => {
    if (!sameItem(current.current, picked)) {
      const t = picked.kind === "slide" ? picked.slide.transition : p.transition;
      const layer: Layer = { key: ++keySeq.current, item: picked, weather: p.weather, transition: current.current && t !== "none" ? t : null };
      setLayers((prev) => [...prev.slice(-1), layer]);
      clearTimeout(cleanup.current);
      cleanup.current = setTimeout(() => setLayers((prev) => prev.slice(-1)), FADE_MS + 200);
    }
    current.current = picked;
    clearTimeout(timer.current);
    // eslint-disable-next-line @typescript-eslint/no-use-before-define
    timer.current = setTimeout(() => void advanceRef.current(), picked.durationMs);
  }, []);
  const advanceRef = useRef<() => Promise<void>>(async () => undefined);

  const advance = useCallback(async () => {
    if (busy.current || !alive.current) return;
    const p = pl.current;
    if (!p) return;
    busy.current = true;
    clearTimeout(timer.current);
    try {
      const now = Date.now() + offset.current;
      rotation.current ??= initialRotation(now);
      for (const [id, at] of failed.current) if (Date.now() - at > IMAGE_RETRY_MS) failed.current.delete(id);
      const usable = { ...p, slides: p.slides.filter((s) => !failed.current.has(s.id)) };

      // Try slides until one loads (each failure is skipped for a minute).
      let picked: ShowItem | null = null;
      for (let tries = 0; tries <= usable.slides.length; tries++) {
        const r = nextItem(rotation.current, usable, now);
        rotation.current = r.state;
        if (r.item.kind !== "slide") {
          picked = r.item;
          break;
        }
        if (await preload(bgUrl(r.item.slide.url))) {
          picked = r.item;
          break;
        }
        failed.current.set(r.item.slide.id, Date.now());
        usable.slides = usable.slides.filter((s) => s.id !== (r.item as { slide: { id: string } }).slide.id);
      }
      if (!alive.current) return;

      // Images didn't load (the network is down and they aren't cached): rather than
      // "coming soon", keep what's on screen and try again shortly.
      const wantedSlides = activeSlides(p, now).length > 0;
      if (picked?.kind === "empty" && wantedSlides && current.current) {
        timer.current = setTimeout(() => void advance(), 10_000);
        return;
      }
      if (!picked) picked = { kind: "empty", durationMs: p.defaultDurationSec * 1000 };
      present(picked, p);
    } finally {
      busy.current = false;
    }
  }, [present]);
  advanceRef.current = advance;

  /** A manual move: the next (1) or previous (-1) slide that's on now; its timer starts over. */
  const step = useCallback(
    async (dir: 1 | -1) => {
      if (busy.current || !alive.current) return;
      const p = pl.current;
      if (!p) return;
      busy.current = true;
      try {
        const now = Date.now() + offset.current;
        rotation.current ??= initialRotation(now);
        const usable = { ...p, slides: p.slides.filter((s) => !failed.current.has(s.id)) };
        for (let tries = 0; tries < usable.slides.length; tries++) {
          const r = stepSlide(rotation.current, usable, now, dir);
          if (!r || r.item.kind !== "slide") return;
          rotation.current = r.state;
          if (!alive.current) return;
          if (await preload(bgUrl(r.item.slide.url))) {
            present(r.item, p);
            setPosition((prev) => ({ index: r.position.index, count: r.position.count, seq: (prev?.seq ?? 0) + 1 }));
            return;
          }
          // Won't load: skip it for a minute and keep going the same way.
          failed.current.set(r.item.slide.id, Date.now());
          usable.slides = usable.slides.filter((s) => s.id !== (r.item as { slide: { id: string } }).slide.id);
        }
      } finally {
        busy.current = false;
      }
    },
    [present],
  );

  // Declared first so StrictMode's remount marks it alive before the playlist effect runs.
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      clearTimeout(timer.current);
      clearTimeout(cleanup.current);
    };
  }, []);

  // Start once there's a playlist; react to changes that make the current item wrong.
  useEffect(() => {
    if (!playlist) return;
    failed.current.clear();
    const cur = current.current;
    const now = Date.now() + offset.current;
    const stale =
      !cur ||
      (cur.kind === "slide" && !playlist.slides.some((s) => s.id === cur.slide.id)) ||
      (cur.kind === "weather" && !playlist.weather) ||
      (cur.kind === "empty" && activeSlides(playlist, now).length > 0);
    if (stale) void advance();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playlist?.version]);

  return { layers, step, position };
}

/** Remote/keyboard keys → a move. Enter is "next"; Escape (the remote's Back) does nothing. */
const KEY_DIR: Record<string, 1 | -1> = {
  ArrowRight: 1,
  ArrowDown: 1,
  PageDown: 1,
  MediaTrackNext: 1,
  Enter: 1,
  ArrowLeft: -1,
  ArrowUp: -1,
  PageUp: -1,
  MediaTrackPrevious: -1,
};

/** A finger (or mouse) that moved less than this is a tap. */
const TAP_SLOP_PX = 24;
/** A mostly sideways move longer than this is a swipe. */
const SWIPE_MIN_PX = 60;

/** Keys from the remote or a keyboard, and taps or swipes on a touch screen, page the slides. */
function useManualMoves(step: (dir: 1 | -1) => void, enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.altKey || e.metaKey || e.defaultPrevented) return;
      const dir = KEY_DIR[e.key];
      if (!dir) return;
      e.preventDefault();
      step(dir);
    };
    let down: { x: number; y: number; id: number } | null = null;
    const onDown = (e: PointerEvent) => {
      if (e.button !== 0 || !e.isPrimary) return;
      down = { x: e.clientX, y: e.clientY, id: e.pointerId };
    };
    const onUp = (e: PointerEvent) => {
      const d = down;
      down = null;
      if (!d || d.id !== e.pointerId) return;
      // Links and buttons on the page keep working.
      if ((e.target as Element | null)?.closest?.("a, button, input, select, textarea")) return;
      const dx = e.clientX - d.x;
      const dy = e.clientY - d.y;
      if (Math.abs(dx) >= SWIPE_MIN_PX && Math.abs(dx) > Math.abs(dy) * 1.5) {
        step(dx < 0 ? 1 : -1); // swipe left: next, like turning a page
        return;
      }
      if (Math.hypot(dx, dy) > TAP_SLOP_PX) return; // a drag that's neither: nothing
      step(e.clientX >= window.innerWidth / 2 ? 1 : -1);
    };
    const onCancel = () => (down = null);
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
    };
  }, [step, enabled]);
}

/** "2 / 7" for a couple of seconds after a manual move. */
function PositionBadge({ position }: { position: Position | null }) {
  const [shown, setShown] = useState<Position | null>(null);
  useEffect(() => {
    if (!position) return;
    setShown(position);
    const t = setTimeout(() => setShown(null), 2500);
    return () => clearTimeout(t);
  }, [position]);
  if (!shown) return null;
  return (
    <div className="tv-pos" aria-live="polite">
      {shown.index} / {shown.count}
    </div>
  );
}

/** Box: the SDK's table mode (pointer, wake lock, shared-screen marker). Standalone: our own wake lock. */
function useTvChrome(preview: boolean) {
  useEffect(() => {
    if (preview) return;
    let stopped = false;
    let undo: (() => void) | undefined;
    void getVenue().then((ctx) => {
      if (stopped) return;
      if (isOnBox(ctx)) {
        const tm = tableMode(ctx);
        undo = () => tm.stop();
        return;
      }
      // Standalone: keep the screen awake where the browser allows it.
      type Sentinel = { release(): Promise<void> };
      const nav = navigator as Navigator & { wakeLock?: { request(t: "screen"): Promise<Sentinel> } };
      if (!nav.wakeLock) return;
      let lock: Sentinel | undefined;
      const take = () => {
        if (document.visibilityState === "visible") nav.wakeLock!.request("screen").then((l) => (lock = l), () => undefined);
      };
      take();
      document.addEventListener("visibilitychange", take);
      undo = () => {
        document.removeEventListener("visibilitychange", take);
        void lock?.release().catch(() => undefined);
      };
    });
    return () => {
      stopped = true;
      undo?.();
    };
  }, [preview]);
}

function PlayQr({ url }: { url: string }) {
  const [svg, setSvg] = useState("");
  useEffect(() => {
    let live = true;
    QRCode.toString(url, { type: "svg", margin: 1, errorCorrectionLevel: "M", color: { dark: "#000000", light: "#ffffff" } })
      .then((s) => live && setSvg(s))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [url]);
  if (!svg) return null;
  return (
    <div className="tv-qr">
      {/* The SVG is generated locally by the qrcode library from the venue's URL. */}
      <div className="tv-qr-code" dangerouslySetInnerHTML={{ __html: svg }} />
      <div className="tv-qr-text">Games &amp; menu on your phone</div>
    </div>
  );
}

function ComingSoon({ name, venue }: { name: string; venue: VenueContext | null }) {
  const logo = isOnBox(venue) ? venue.game.theme.logoDarkUrl || venue.game.theme.logoUrl : undefined;
  return (
    <div className="tv-empty">
      {logo ? <img className="tv-empty-logo" src={logo} alt="" /> : <div className="tv-empty-name">{name}</div>}
      <div className="tv-empty-rule" />
      <div className="tv-empty-text">Menu coming soon</div>
    </div>
  );
}

function LayerView({ layer, name, venue }: { layer: Layer; name: string; venue: VenueContext | null }) {
  const it = layer.item;
  return (
    <div className={`tv-layer${layer.transition ? ` tv-in-${layer.transition}` : ""}`}>
      {it.kind === "slide" && <img className="tv-img" src={bgUrl(it.slide.url)} alt={it.slide.title} />}
      {it.kind === "weather" && layer.weather && <WeatherSlide weather={layer.weather.data} forecast={layer.weather.forecast} />}
      {it.kind === "empty" && <ComingSoon name={name} venue={venue} />}
    </div>
  );
}

/** "4:30 PM" / "16:30" and "Wednesday, November 12" in the venue's zone. */
function formatClock(now: number, tz: string, hour24: boolean): { time: string; date: string } {
  const fmt = (opts: Intl.DateTimeFormatOptions) => {
    try {
      return new Intl.DateTimeFormat("en-US", { timeZone: tz, ...opts }).format(now);
    } catch {
      return new Intl.DateTimeFormat("en-US", opts).format(now);
    }
  };
  return {
    time: fmt({ hour: "numeric", minute: "2-digit", hourCycle: hour24 ? "h23" : "h12" }),
    date: fmt({ weekday: "long", month: "long", day: "numeric" }),
  };
}

/** The corner readout: time, date and/or the current weather, as the admin chose. */
function ClockOverlay({ overlay: o, timezone, clockOffset, hideWeather }: { overlay: NonNullable<Playlist["overlay"]>; timezone: string; clockOffset: number; hideWeather: boolean }) {
  // Ticks every second so the minute turns over on time; only this small box re-renders.
  const now = useNow(1000, clockOffset);
  const { time, date } = formatClock(now, timezone, o.hour24);
  const w = !hideWeather ? o.weather : null;
  if (!o.time && !o.date && !w) return null;
  return (
    <div className="tv-ov">
      {o.time && <div className="tv-ov-time">{time}</div>}
      {o.date && <div className="tv-ov-date">{date}</div>}
      {w && (
        <div className="tv-ov-wx">
          <WeatherIconSvg icon={describeWeather(w.now.code).icon} isDay={w.now.isDay} />
          <span>
            {w.now.temp}°{w.units === "imperial" ? "F" : "C"}
          </span>
        </div>
      )}
    </div>
  );
}

export function TvPage() {
  const preview = new URLSearchParams(location.search).has("preview");
  const { playlist, clockOffset } = usePlaylist({ intervalMs: preview ? 3000 : 5000, reloadOnNewBuild: !preview });
  const venue = useVenue();
  useTvChrome(preview);
  const { layers, step, position } = useSlideshow(playlist, clockOffset);
  // Not in the admin's live preview: clicks there are the admin's, not a guest's.
  useManualMoves(step, !preview);
  const now = useNow(5000);
  const onBox = isOnBox(venue);
  // The staff's announcement, drawn as a TV-sized strip. SDK 0.11.0: "show" can keep it to
  // phones (then not here), and "position" puts it at the top (default) or the bottom.
  const active = onBox ? activeAnnouncement(venue, now) : undefined;
  const announcement = active && active.show !== "phones" ? active : undefined;
  const announceAt = announcement?.position === "bottom" ? "bottom" : "top";
  const playUrl = onBox ? venue.venue.playUrl : undefined;
  const name = playlist?.name ?? (onBox ? venue.game.displayName : "Menu");

  useEffect(() => {
    document.documentElement.classList.add("tv-root");
    return () => document.documentElement.classList.remove("tv-root");
  }, []);

  // The weather slide already shows the weather: don't repeat it in the corner.
  const onWeatherSlide = layers[layers.length - 1]?.item.kind === "weather";
  const overlay = playlist?.overlay ?? null;
  const clock = overlay && playlist ? <ClockOverlay overlay={overlay} timezone={playlist.timezone} clockOffset={clockOffset} hideWeather={onWeatherSlide} /> : null;
  // The QR code lives bottom-right; a clock there stacks above it instead of covering it.
  const qr = playUrl ? <PlayQr url={playUrl} /> : null;
  const sharesQrCorner = overlay?.position === "bottom-right";

  return (
    <div className={`tv-page${preview ? "" : " tv-touch"}${announcement ? ` has-announce-${announceAt}` : ""}`}>
      {layers.map((l) => (
        <LayerView key={l.key} layer={l} name={name} venue={venue} />
      ))}
      {!playlist && <div className="tv-layer tv-blank" />}
      {announcement && (
        <div className={`tv-announce tv-announce-${announceAt}`} role="status">
          {announcement.text}
        </div>
      )}
      <PositionBadge position={position} />
      {clock && !sharesQrCorner && <div className={`tv-corner tv-${overlay!.position}`}>{clock}</div>}
      {(qr || (clock && sharesQrCorner)) && (
        <div className="tv-corner tv-bottom-right">
          {sharesQrCorner && clock}
          {qr}
        </div>
      )}
    </div>
  );
}
