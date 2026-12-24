# Bar Games integration: Menu (app)

**Level 1, `kind: "app"`, SDK 0.36.0, game kit 0.10.6.** An app (formerly "display module") has no rooms, players, events or
commands. What it takes from the box is the venue's name, theme, location, time zone,
units, games-list address and announcement.

## Manifest
`bargames.json`: id `menu`, `kind: "app"`, port 3005, routes `/` (phone), `/tv`
(TV), `/tv.json` (the TV as a scene), `/admin` (host), `network.internet: true` (Open-Meteo), `env.DATA_DIR=/data`,
256m. `events` and `commands` are empty. `routing.basePath: true` (SDK 0.10.0: it runs under
`https://<venue host>/menu/`). `npx bargames validate .` passes (with the
expected "not pinned by digest" warning).

## `npx bargames check` (SDK 0.36.0 mock box with `--base /menu`, server on a spare port)
```
menu@0.10.0 · level 1 · http://127.0.0.1:3116
✓ health /health → 200
✓ /__bargames/venue.json returns the box's branding ("Menu (mock)")
✓ /__bargames/theme.css served
✓ scene (routes.scene) /tv.json → a valid scene, with an ETag
✓ scene (routes.scene): 7 pictures fetched
✓ scene (routes.scene) uses rounded corners or blends: look at it with "Older TV" ticked in the preview (/__bargames/scene-preview?url=/tv.json)
✓ phone page (routes.player) / → 200
✓ TV view (routes.table) /tv → 200

all checks passed
```
On Windows with Node 24, the CLI then prints `Assertion failed: !(handle->flags &
UV_HANDLE_CLOSING) … async.c` as it exits. That is a libuv quirk on process exit, after
the result.

Checked by hand through the mock gateway (`--announce`). The mock lists the menu in `venue.apps`:
- TV: mock theme; `<html data-bargames-screen="shared">`; the announcement strip; the QR
  code to `venue.playUrl`; pointer hidden.
- Phone: mock theme; the kit's `VenueAnnouncement` at the top; `BackToGames` with "Also
  playing" at the bottom.
- No console errors.

## Path routing (SDK 0.10.0, `https://<venue host>/menu/`)
- The gateway strips `/menu`, so the server's routes don't change. The prefix comes from
  `BG_BASE_PATH` (box) or `BASE_PATH` (self-hosted); unset, the menu runs at the root as before.
- `index.html` is served by the kit's `serveSpa(app, { dist, basePath: bg.basePath })`,
  which injects `<meta name="bargames-base">` and `<base href="/menu/">`. Vite builds with
  `base: "./"`. At the root, kit 0.6.1 adds only `<base href="/">`, so a deep link such as
  `/tv/` still loads its assets.
- The client adds the prefix with the SDK's `bgUrl()`: every API call (`client/src/api.ts`,
  `usePlaylist.ts`), slide images (the playlist still hands out `/slides/<file>`), the
  admin's links to the TV and phone pages and its TV preview iframe. `main.tsx` strips
  `basePath()` before picking the page. The kit's `staffSignIn` and `useGameName` get
  `basePath()` as their server URL.
- Shared origin: browser storage keys are `menu.adminToken` and `menu.lastPlaylist`. The
  menu sets no cookies and has no service worker.
- Tests: `server/test/basepath.test.ts` (prefix injected on every page, routes unchanged,
  untouched at the root). By hand on `mock-box --base /menu`, through the mock gateway:
  - phone, TV (slides, QR, announcement) and admin (box password, an upload, links, the
    preview) all load under `/menu/`;
  - staff sign-in through `/__bargames/staff?next=/menu/admin` works;
  - no 4xx responses and no page errors;
  - the same pages at the root, standalone, are unchanged.

## Announcements and the box admin link (SDK 0.11.0)
- The TV draws the staff announcement itself (`activeAnnouncement`). It skips one with
  `show: "phones"` and puts it at the top or the bottom per `position`. With a bottom strip
  the bottom corners (QR code, clock) move up above it; with a top one the top corners move
  down.
- Phone and admin use the kit's `VenueAnnouncement`, which follows `show` and `position`
  itself. The page gets bottom padding when it's fixed at the bottom, so it doesn't cover
  "← All games".
- The venue comes from the kit's `useVenue` (`watchVenue`), so on box 0.12.0 announcements
  come and go within seconds.
- The admin has the kit's `<BoxAdminLink>` ("← Box admin") at the top, on a box only.
- Checked on `mock-box --base /menu`, with `show`, `position` and `adminUrl` patched into
  `venue.json`, since the mock can't set them. Every combination of
  everywhere/tvs/phones × top/bottom behaves as above. Standalone shows no link and no strip.

## Native scene (SDK 0.36.0, box 0.56.0: the Venuebox Roku app)
- `GET /tv.json` (`routes.scene`) is what `/tv` shows now, as JSON the TV draws itself. No
  sign-in, no redirect; every link in it is relative, so it works under `/menu/`. The menu is
  the same on every TV, so `bg.screen(req)` isn't used.
- `server/src/scene.ts` lays it out; `shared/src/loop.ts` writes the rotation out as a list to
  loop. "Weather every N slides" runs the same `nextItem` as `/tv`; "every N minutes" is a
  slide with its own timer (`every`).
- Pictures (`server/src/sceneImages.ts`): a slide that is already a plain PNG or JPEG within
  1920x1080 and 1 MB goes out as it is. Others (WebP, heavy PNGs, progressive JPEGs) get a copy
  in `DATA_DIR/scene/`, made in the background on a box. A slide whose picture isn't ready or
  can't be read is left out. Weather icons are PNGs drawn from the same SVG as the pages'.
- `bg.sceneChanged()`: while a TV draws the scene (asked in the last 2 minutes) the server
  compares it every 5 s, and right after a staff edit, and tells the box when it differs. So
  schedule and closing times, new weather and edits all count. Business hours can be up to
  30 s late (the SDK's venue cache).
- Level 2 (SDK 0.36.0): the clock, `every`, up to 200 slides, each slide's own transition,
  rounded corners, a blend behind the weather, and:
  - `id` on every slide (the slide's own id; `-2`, `-3` when the list repeats it), so the TV
    keeps its place when the menu changes;
  - `required` on slide pictures: one that won't load is skipped, as on `/tv`;
  - `captions`: along the bottom, beside the QR code and the corner readout;
  - `offline`: with the box or network away the menu stays up for 4 hours. The TV can't
    follow schedules or closing times in that time.
- Older Roku apps (0.4.x) skip what they don't know, and the scene is made for that:
  - they play the timed weather in its place in the list, so the menu is repeated to fill the
    interval (within the 60 slides they read) and the weather comes about as often;
  - in a menu of 60 or more the weather sits at place 60, and they show the first 59 slides;
  - the clock's box is a one-cell grid, which they skip along with the clock.
- A menu of 60 or more with the weather every few slides gets fewer weather slides when the
  document would pass 256 KB.
- Different from `/tv`: every transition but "none" is a fade; no logo on "Menu coming soon"
  (the venue's may be an SVG); no remote paging.
- The box's TV app draws the staff announcement, so it isn't in the scene.
- Off a box `/tv.json` answers too, but nothing asks for it, and no copies are made until
  something does.
- Tests: `shared/test/loop.test.ts`, `server/test/scene.test.ts`. By hand on
  `mock-box --base /menu`: the scene preview beside `/tv` and as an older TV, the clock, the
  weather coming when due, an edit and a closing time both reported to the box. 0.9.0's scene
  was cast to a real Roku (app 0.4.2); level 2 not yet.

## Paging the TV by remote, keyboard or touch (0.8.0)
- Keys (TvPage `useManualMoves`):
  - forward: ArrowRight, ArrowDown, PageDown, MediaTrackNext and Enter;
  - back: ArrowLeft, ArrowUp, PageUp and MediaTrackPrevious;
  - Escape (the remote's Back) does nothing.
- They reach the page from:
  - the Venuebox apps (the TVs page remote, the Android TV D-pad);
  - screens plugged into the box (box 0.38.1 sends the remote's arrows, Select and Back);
  - a keyboard.

  AirPlay and Roku TVs' own remotes never reach the page.
- Touch: a tap on the right half goes forward, the left half back. A sideways swipe of 60 px
  or more is one move (swipe left goes forward). A drag that's neither does nothing, and
  links and buttons keep working.
  - A screen nobody touches never gets pointer events, so there's no touch check.
  - The TV page has `touch-action: none`.
- A manual move restarts that slide's timer. Only slides on now are visited (schedule and
  business hours), wrapping around; weather and "coming soon" are skipped
  (`shared` `stepSlide`). It doesn't count toward "weather every N slides".
- "2 / 7" shows bottom centre for 2.5 s after a move.
- The admin's live preview ignores keys and clicks.
- Tests: `stepSlide` in `shared/test/rotation.test.ts`. By hand on `mock-box --base /menu`
  with four slides, one not on today:
  - every key in both directions, wrapping and skipping;
  - the badge;
  - the timer restart (still on the slide 6 s after a move, moved on after its 8 s);
  - taps on each half, swipes both ways, a small drag (nothing), a mouse click;
  - the preview staying inert.

## Business hours (SDK 0.24.0, box 0.35.0)
- Each slide can have a business-hours rule, set in its Schedule panel. It's off by default
  ("Any time"):
  - only while the venue is open;
  - only while it's closed ("See you tomorrow");
  - only in the last N minutes before closing (5–240; a last-call slide).
- The rule combines with the slide's day and time schedule.
- The server asks `bg.venueOpen()` and puts `{ known, open, opensAt?, closesAt? }` in the
  playlist, only when known. `shared/src/hours.ts` decides moment by moment from that
  snapshot, so a TV flips at the right second between polls, and the TV, phone and admin agree.
- Hours not known (standalone, an older box, hours not set, no time zone): the playlist has
  `hours: null` and every rule is ignored, so the menu behaves exactly as before.
- The admin's Schedule panel shows what the box says ("open now, closing at 2:00 AM") or why
  the rule has no effect yet. Off a box the section is hidden unless a slide already has a rule.
- Not `openHoursOnly`: the menu should keep running when the venue is closed.
- Tests:
  - `shared/test/hours.test.ts`;
  - the business-hours cases in `server/test/bargames.test.ts` (an older box, hours not set,
    hours set compared with the SDK's own `venueOpen`) and `api.test.ts` (standalone).
  - By hand on `mock-box --base /menu` with `/__bargames/dev/hours?state=none|closes&in=20|open|closed`:
    the playlist and the TV showed exactly the right slides in each state.

## On-screen keyboard (kit 0.10.6, the box's touch screens)
- `<OnScreenKeyboard />` is mounted once in `client/src/main.tsx`; only the admin has fields.
- Every field the admin types in has `maxLength`, and Enter does the obvious thing:
  - Sign-in: a form.
  - Slide name and seconds: small forms; Enter saves.
  - Settings: one form; Enter saves.
  - Place search: Enter searches (its `keydown` handler cancels the form submit).
  - Coordinates: Enter applies them.
- Numbers are `type="text" inputMode="numeric"`; the server checks the ranges.
- Latitude and longitude are plain text (`autoCapitalize="none"`): decimal pads have no minus
  sign.
- Schedule times are hour and minute dropdowns, not `<input type="time">`, whose picker touch
  can't reach on the box. Dropdowns open as the kit's big-button list there.
- No kiosk use (`useSharedScreen` not needed): the admin is for staff.
- Tested with `?bg_keyboard=1` at 1920x1080 (standalone) and 3840x2160 (mock box, `--base /menu`):
  - signed in, then typed in every field with the kit's keys;
  - Enter behaves as above;
  - dropdowns open the big-button list;
  - a bottom announcement sits above the keyboard.
- Without the flag, and with `?bg_keyboard=0`, at 390 px: no keyboard and no sideways scroll.

## Server (`server/src/bargames.ts`, `server/src/app.ts`)
- `createBarGames({ gameId: "menu" })`. The middleware is mounted before `/api`, the
  static files and the SPA catch-all. The status provider returns `{ rooms: [] }`.
- `/api/config` → `gameName`. On a box that's the venue's display name; standalone it's
  the admin's name setting, then `GAME_NAME`, then "Menu".
- `venueFacts()` reads `venue.location`, `venue.timezone` and `venue.units`. These are
  the defaults for the weather and schedules; the admin's own settings override them.
  If the box can't be reached, the SDK falls back to its last context.
- Staff sign-in (SDK 0.7.0): `routes.admin` is `/admin`, and the kit's `adminRouter`
  gets `trusted: (req) => bg.isStaff(req)`. The admin page calls `staffSignIn()` before
  the password form. Staff who open the menu's settings from the box admin go straight
  in. `isStaff` trusts the gateway's headers only on a box, so standalone is unchanged
  (tested both ways in `server/test/bargames.test.ts`). Checked in a browser on the mock
  box: `/__bargames/staff?next=/admin` opens the admin without the password, and
  `?off=1` brings the form back.
- The box's admin password (SDK 0.8.0): `createAdminAuth({ venuePassword: (pw, ip) =>
  bg.checkVenuePassword(pw, ip) })`. It works on the menu's login, even before the menu
  has a password of its own. With `onBox: bg.connected` (kit 0.5.1) the box's password
  takes over: `/api/admin/status` says `venueLogin`, so the admin page shows the box
  sign-in form first. A separate menu password can be set only when `setupAllowed`
  (the box vouches for staff), and `/api/admin/setup` refuses guests, so nobody on the
  venue Wi-Fi can claim the menu. The box limits guesses; standalone it's always
  refused, and the first-run setup screen works as before. Tested with a fake core, and in a browser on
  the mock box (`box-password`).
- Admin login uses the kit's `adminRouter` and `clientIp` (`bg.clientIp`). Per-IP
  lockout is off standalone (behind Cloudflare, a whole venue shares one IP) and on
  with a box.

## TV view (`/tv`, `client/src/pages/TvPage.tsx`): step 7 checklist
- [x] The URL alone shows the slideshow: no prompt, no gesture.
- [x] No audio.
- [x] Fills 1920×1080 with no scrolling. Slides use `object-fit: contain`, and overlay
  text scales off the 16:9 height (QR caption about 2.6vh, announcement about 4.6vh,
  weather 3–24vh) within the `--bg-safe-*` margins.
- [x] Recovers on its own:
  - polls `/api/playlist` every 5 s, backing off to at most 60 s while the server is
    unreachable;
  - keeps the last good playlist, in memory and in localStorage;
  - if images won't load, keeps the current slide on screen rather than blanking;
  - reloads when the server's client build changes;
  - after a render crash, reloads after 10 s.
- [x] Light animation: one transition per slide change (1–1.2 s, or none), static
  otherwise.
- [x] Nothing needs a pointer. `tableMode(ctx)` is on with a box. Standalone it uses its
  own wake lock and `cursor: none`.
- The announcement is drawn by the module itself (`activeAnnouncement`), without the
  `bargames-announcement` class, so the shared-screen CSS doesn't hide it.

## Container
- Writes only under `/data`: `admin.json`, `settings.json`, `slides.json`,
  `slides/<id>.<ext>`, `scene/<file>.<jpg|png>` (copies for scene TVs; safe to delete).
- Multi-stage `Dockerfile`, `USER node`, `/data` chowned.
- Tested on a Linux Docker host (2026-11-11, throwaway build, removed afterwards):
  - `docker build --platform linux/amd64 .` from the source tree, with no `node_modules`
    or `dist`: OK, 390 MB.
  - `docker run --read-only --tmpfs /tmp --cap-drop ALL --memory 256m -v vol:/data`:
    started; `/health` answered.
  - An 18 MB, 24-megapixel JPEG upload was shrunk to 1620×1080. Memory afterwards was
    88 MiB; no OOM.
  - Writing to `/app` fails (read-only); the process runs as uid 1000.

## Standalone
Everything box-only is behind `bg.connected` (server) or `isOnBox(ctx)` (client). Tests
in `server/test/bargames.test.ts` check standalone behavior:
- `venue.json` says `standalone: true`;
- the name comes from `GAME_NAME` or the admin setting;
- the admin state shows no venue;
- `status` needs the token.

They also run it against a fake box core. The venue's location, zone and units become the
defaults, and the admin's own choices override them.

## Image
- `ghcr.io/thezigpc/menu:<version>` (0.10.0 is on SDK 0.36.0, kit 0.10.6), published by `.github/workflows/publish-image.yml`
  (copied unchanged from the snippet).
- Repo: https://github.com/thezigpc/VenueboxMenu (public). The package is public too; an
  anonymous pull of 0.1.0 returned 200. The workflow's build on GitHub is the
  clean-checkout build.

## SDK requests
- None blocking.
- Nice to have: a `tableMode` option to leave out the "Reconnecting…" strip, or
  guidance for apps on it. The menu doesn't call `setState`, so a TV keeps
  showing the last playlist during an outage.
