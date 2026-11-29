// Bar Games: standalone stays standalone; on a (fake) box the venue's name, location,
// time zone and units are the defaults, and the admin's own choices still win.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import type { AdminState, Playlist } from "@menu/shared";
import { venueOpen } from "@bargames/sdk";
import { makeImage, startApp, type TestApp } from "./helpers.js";

const TOKEN = "test-token";
/** What the box's gateway adds for a browser signed in to the box admin. */
const STAFF = { "x-bargames-via": "1", "x-bargames-staff": "1" };

describe("standalone", () => {
  let t: TestApp;
  before(async () => (t = await startApp({ gameName: "Kava Menu" })));
  after(() => t.stop());

  test("venue.json says standalone and the name is GAME_NAME", async () => {
    const v = (await (await t.get("/__bargames/venue.json")).json()) as { standalone: boolean };
    assert.equal(v.standalone, true);
    assert.deepEqual(await (await t.get("/api/config")).json(), { gameName: "Kava Menu" });
  });

  test("the admin's name setting wins standalone", async () => {
    const token = await t.login();
    await t.send("PUT", "/api/admin/settings", { name: "The Root Bar" }, token);
    assert.deepEqual(await (await t.get("/api/config")).json(), { gameName: "The Root Bar" });
    const s = (await (await t.get("/api/admin/state", token)).json()) as AdminState;
    assert.equal(s.venue, null);
  });

  test("standalone has no box sign-in", async () => {
    const s = (await (await t.get("/api/admin/status")).json()) as { venueLogin: boolean };
    assert.equal(s.venueLogin, false);
  });

  test("there's no box password standalone", async () => {
    assert.equal((await t.send("POST", "/api/admin/login", { password: "box-password" })).status, 401);
  });

  test("gateway staff headers are ignored standalone", async () => {
    const staff = { "x-bargames-via": "1", "x-bargames-staff": "1" };
    const status = (await (await fetch(t.url + "/api/admin/status", { headers: staff })).json()) as { trusted: boolean };
    assert.equal(status.trusted, false);
    assert.equal((await fetch(t.url + "/api/admin/trusted", { method: "POST", headers: staff })).status, 403);
  });

  test("status needs the box's token", async () => {
    assert.equal((await t.get("/__bargames/status")).status, 401);
  });
});

/** A fake box core serving a venue with a location, time zone and units (plus `extra` venue fields). */
async function fakeCore(extra: Record<string, unknown> = {}): Promise<{ url: string; close: () => Promise<void> }> {
  const srv = http.createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return void res.writeHead(401).end();
    if (req.url === "/internal/venue") {
      const theme = { colors: { background: "#0b2a2a", surface: "#12403f", text: "#f2fffd", primary: "#ff4fa3", accent: "#ffd23f" } };
      res.writeHead(200, { "content-type": "application/json" });
      return void res.end(
        JSON.stringify({
          protocol: 1,
          venue: {
            name: "Test Bar",
            theme,
            playUrl: "https://play.testbar.example",
            location: { latitude: 47.6062, longitude: -122.3321, label: "Seattle, WA" },
            timezone: "America/Los_Angeles",
            units: "metric",
            ...extra,
          },
          game: { id: "menu", displayName: "Menu at Test Bar", theme },
          standalone: false,
          generatedAt: new Date().toISOString(),
        }),
      );
    }
    if (req.url === "/internal/events") return void res.writeHead(204).end();
    if (req.url === "/internal/venue-password") {
      let body = "";
      req.on("data", (d) => (body += d));
      req.on("end", () => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: JSON.parse(body).password === "box-password" }));
      });
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  return {
    url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`,
    close: () => new Promise((r) => srv.close(() => r())),
  };
}

describe("on a box", () => {
  let core: Awaited<ReturnType<typeof fakeCore>>;
  let t: TestApp;
  before(async () => {
    core = await fakeCore();
    t = await startApp({ coreUrl: core.url, token: TOKEN, gameName: "Kava Menu" });
  });
  after(async () => {
    await t.stop();
    await core.close();
  });

  test("the venue's name for the module", async () => {
    assert.deepEqual(await (await t.get("/api/config")).json(), { gameName: "Menu at Test Bar" });
    assert.equal(((await (await t.get("/__bargames/venue.json")).json()) as { standalone: boolean }).standalone, false);
  });

  test("status lists no rooms", async () => {
    const r = await fetch(t.url + "/__bargames/status", { headers: { authorization: `Bearer ${TOKEN}` } });
    assert.deepEqual(await r.json(), { rooms: [] });
  });

  test("weather defaults to the venue's location, zone and units", async () => {
    const p = (await (await t.get("/api/playlist")).json()) as Playlist;
    assert.equal(p.timezone, "America/Los_Angeles");
    assert.equal(p.weather?.data.label, "Seattle, WA");
    assert.equal(p.weather?.data.units, "metric");
    assert.ok(t.net.calls.some((u) => u.includes("latitude=47.6062") && u.includes("timezone=America%2FLos_Angeles")));
  });

  test("on a box the sign-in form comes first and guests can't claim the menu", async () => {
    type S = { setupNeeded: boolean; venueLogin: boolean; setupAllowed: boolean };
    const guest = (await (await t.get("/api/admin/status")).json()) as S;
    assert.deepEqual([guest.setupNeeded, guest.venueLogin, guest.setupAllowed], [true, true, false]);
    // A guest on the venue Wi-Fi can't set the menu's password first.
    assert.equal((await t.send("POST", "/api/admin/setup", { password: "guest-grabs-it" })).status, 403);
    const staff = (await (await fetch(t.url + "/api/admin/status", { headers: STAFF })).json()) as S;
    assert.equal(staff.setupAllowed, true);
  });

  test("the box's admin password opens the admin before the menu has its own", async () => {
    const status = (await (await t.get("/api/admin/status")).json()) as { setupNeeded: boolean };
    assert.equal(status.setupNeeded, true);
    assert.equal((await t.send("POST", "/api/admin/login", { password: "not-it" })).status, 409);
    const r = (await (await t.send("POST", "/api/admin/login", { password: "box-password" })).json()) as { token: string };
    assert.equal((await t.get("/api/admin/state", r.token)).status, 200);
    // Using it doesn't set up a menu password: the setup screen is still there.
    assert.equal(((await (await t.get("/api/admin/status")).json()) as { setupNeeded: boolean }).setupNeeded, true);
  });

  test("staff signed in to the box get an admin session without the password", async () => {
    const staff = { "x-bargames-via": "1", "x-bargames-staff": "1" };
    const status = (await (await fetch(t.url + "/api/admin/status", { headers: staff })).json()) as { trusted: boolean };
    assert.equal(status.trusted, true);
    const r = (await (await fetch(t.url + "/api/admin/trusted", { method: "POST", headers: staff })).json()) as { token: string };
    assert.equal((await t.get("/api/admin/state", r.token)).status, 200);
    // Without the gateway's word (a guest, or a direct request) there's no shortcut.
    assert.equal((await fetch(t.url + "/api/admin/trusted", { method: "POST", headers: { "x-bargames-staff": "1" } })).status, 403);
    assert.equal((await fetch(t.url + "/api/admin/trusted", { method: "POST", headers: { "x-bargames-via": "1" } })).status, 403);
  });

  test("the admin's own choices override the venue's", async () => {
    // Staff (vouched for by the box) may still set a separate menu password.
    const setup = await fetch(t.url + "/api/admin/setup", {
      method: "POST",
      headers: { ...STAFF, "content-type": "application/json" },
      body: JSON.stringify({ password: "correct horse battery" }),
    });
    assert.equal(setup.status, 200);
    const token = ((await setup.json()) as { token: string }).token;
    // With the menu's own password set, both it and the box's still work.
    assert.equal((await t.send("POST", "/api/admin/login", { password: "correct horse battery" })).status, 200);
    assert.equal((await t.send("POST", "/api/admin/login", { password: "box-password" })).status, 200);
    assert.equal((await t.send("POST", "/api/admin/login", { password: "wrong-password" })).status, 401);
    const before = (await (await t.get("/api/admin/state", token)).json()) as AdminState;
    assert.deepEqual(before.venue, { location: { latitude: 47.6062, longitude: -122.3321, label: "Seattle, WA" }, timezone: "America/Los_Angeles", units: "metric" });
    await t.send("PUT", "/api/admin/settings", { timezone: "America/Denver", weather: { units: "imperial", location: { latitude: 39.74, longitude: -104.99, label: "Denver" } } }, token);
    const p = (await (await t.get("/api/playlist")).json()) as Playlist;
    assert.equal(p.timezone, "America/Denver");
    assert.equal(p.weather?.data.label, "Denver");
    assert.equal(p.weather?.data.units, "imperial");
  });
});

// SDK 0.24.0 business hours: the playlist carries them only when known, and the admin says why not.
describe("business hours", () => {
  const ALL_DAY = { open: "00:00", close: "00:00" };
  const HOURS = { sun: ALL_DAY, mon: ALL_DAY, tue: ALL_DAY, wed: ALL_DAY, thu: ALL_DAY, fri: ALL_DAY, sat: ALL_DAY };

  async function withCore(extra: Record<string, unknown>, fn: (t: TestApp) => Promise<void>) {
    const core = await fakeCore(extra);
    const t = await startApp({ coreUrl: core.url, token: TOKEN });
    try {
      await fn(t);
    } finally {
      await t.stop();
      await core.close();
    }
  }
  const staffToken = async (t: TestApp) =>
    ((await (await fetch(t.url + "/api/admin/trusted", { method: "POST", headers: STAFF })).json()) as { token: string }).token;

  test("an older box (no hours): rules are ignored, the admin says why", async () => {
    await withCore({}, async (t) => {
      const p = (await (await t.get("/api/playlist")).json()) as Playlist;
      assert.equal(p.hours, null);
      const st = (await (await t.get("/api/admin/state", await staffToken(t))).json()) as AdminState;
      assert.deepEqual(st.hours, { known: false, open: false, why: "unsupported" });
    });
  });

  test("hours not set yet: still ignored, why is not-set", async () => {
    await withCore({ hoursSupported: true }, async (t) => {
      assert.equal(((await (await t.get("/api/playlist")).json()) as Playlist).hours, null);
      const st = (await (await t.get("/api/admin/state", await staffToken(t))).json()) as AdminState;
      assert.equal(st.hours?.known, false);
      assert.equal(st.hours?.why, "not-set");
    });
  });

  test("hours set: the playlist carries the box's answer and each slide's rule", async () => {
    const venue = { hoursSupported: true, hours: HOURS, timezone: "America/Los_Angeles" };
    await withCore(venue, async (t) => {
      const token = await staffToken(t);
      const up = (await (await t.upload(await makeImage(800, 450), "last-call.jpg", token)).json()) as { value: { id: string } };
      assert.equal((await t.send("PATCH", `/api/admin/slides/${up.value.id}`, { hours: { show: "closing", minutes: 30 } }, token)).status, 200);
      const p = (await (await t.get("/api/playlist")).json()) as Playlist;
      const expected = venueOpen(venue, Date.now());
      assert.equal(p.hours?.known, true);
      assert.equal(p.hours?.open, expected.open);
      assert.equal(p.hours?.closesAt, expected.closesAt);
      assert.deepEqual(p.slides.find((s) => s.id === up.value.id)?.hours, { show: "closing", minutes: 30 });
      const st = (await (await t.get("/api/admin/state", token)).json()) as AdminState;
      assert.equal(st.hours?.known, true);
      assert.equal(st.hours?.why, undefined);
    });
  });
});
