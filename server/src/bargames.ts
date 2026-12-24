// The module's single connection to a Bar Games box (see BARGAMES.md).
//
// Off a box (no BG_CORE_URL / BG_GAME_TOKEN env) every call here is a no-op and the
// module runs exactly as it does standalone: that's guaranteed by the SDK.
//
// An app (a screen for the venue, not a game) has no rooms, players, events or commands: level 1 is the venue's
// name, colors, location, time zone and units, plus an empty status for the box.

import { createBarGames, type BarGames } from "@bargames/sdk/server";
import type { AdminState, HoursState, Location, Units } from "@menu/shared";
import type { SceneColors } from "./scene.js";
import { log } from "@bargames/gamekit/server";

export function makeBarGames(opts: { coreUrl?: string; token?: string; defaultName: string }): BarGames {
  const bg = createBarGames({ gameId: "menu", defaultName: opts.defaultName, coreUrl: opts.coreUrl, token: opts.token });
  // The box asks every package for status; an app has no rooms to list.
  bg.setStatusProvider(() => ({ rooms: [] }));
  return bg;
}

/** What the box knows about the venue that the menu uses (all optional, SDK 0.5.0+). */
export interface VenueFacts {
  name: string;
  location: Location | null;
  timezone: string | null;
  units: Units | null;
  /** The venue's colors with the app's accent (for the scene; pages use the theme CSS). */
  colors: Partial<SceneColors> | null;
  /** The venue's games page, for the TV's QR code. */
  playUrl: string | null;
}

/** The venue's facts on a box; null standalone or when the box can't be reached. */
export async function venueFacts(bg: BarGames): Promise<VenueFacts | null> {
  if (!bg.connected) return null;
  try {
    const ctx = await bg.venue();
    const v = ctx.venue;
    const loc = v.location;
    return {
      name: ctx.game.displayName,
      location:
        loc && Number.isFinite(loc.latitude) && Number.isFinite(loc.longitude)
          ? { latitude: loc.latitude, longitude: loc.longitude, ...(loc.label ? { label: loc.label } : {}) }
          : null,
      timezone: v.timezone || null,
      units: v.units === "imperial" || v.units === "metric" ? v.units : null,
      colors: ctx.game.theme?.colors ?? null,
      playUrl: v.playUrl || null,
    };
  } catch (err) {
    log.warn("bargames", "venue context unavailable", { err: String(err) });
    return null;
  }
}

/**
 * The venue's business hours now (SDK 0.24.0, box 0.35.0+), for slides tied to them. null
 * standalone or when the box can't be asked. `known: false` (with `why`) when the box doesn't
 * keep hours or the venue hasn't set them: the playlist then leaves hours out, so every
 * slide's hours rule is ignored and the menu runs as before.
 */
export async function venueHours(bg: BarGames): Promise<AdminState["hours"]> {
  if (!bg.connected) return null;
  try {
    const h = await bg.venueOpen();
    return {
      known: h.known,
      open: h.open,
      ...(h.opensAt ? { opensAt: h.opensAt } : {}),
      ...(h.closesAt ? { closesAt: h.closesAt } : {}),
      ...(h.why ? { why: h.why } : {}),
    };
  } catch (err) {
    log.warn("bargames", "business hours unavailable", { err: String(err) });
    return null;
  }
}

/** What the playlist carries: the hours only when they're known. */
export function playlistHours(h: AdminState["hours"]): HoursState | null {
  if (!h?.known) return null;
  return { known: true, open: h.open, ...(h.opensAt ? { opensAt: h.opensAt } : {}), ...(h.closesAt ? { closesAt: h.closesAt } : {}) };
}
