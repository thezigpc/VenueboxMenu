// The TV view as a scene (SDK 0.36.0): valid JSON, pictures a TV with no browser can load, and
// the box told when it changes.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { checkScene, sceneForWire, type SceneDocument, type SceneItem } from "@bargames/sdk";
import type { Playlist, PublicSlide } from "@menu/shared";
import { buildScene, sceneColors } from "../src/scene.js";
import { MAX_SCENE_BYTES, sceneCopy } from "../src/sceneImages.js";
import { makeImage, startApp, type TestApp } from "./helpers.js";

const TOKEN = "test-token";
const STAFF = { "x-bargames-via": "1", "x-bargames-staff": "1" };

async function sceneOf(t: TestApp): Promise<SceneDocument> {
  const r = await fetch(t.url + "/tv.json", { redirect: "manual" });
  assert.equal(r.status, 200);
  const raw = await r.text();
  const doc = JSON.parse(raw) as SceneDocument;
  const c = checkScene(doc, raw);
  assert.deepEqual([c.errors, c.warnings], [[], []]);
  return doc;
}
const allItems = (d: SceneDocument): SceneItem[] => [...(d.overlay ?? []), ...d.slides.flatMap((s) => s.items)];
const texts = (d: SceneDocument) => allItems(d).flatMap((i) => (i.type === "text" ? [i.text] : []));
const fullPictures = (d: SceneDocument) => d.slides.flatMap((s) => s.items).flatMap((i) => (i.type === "image" && i.w === 1920 ? [i.url] : []));

/** Every picture but the box's own QR code loads, relative to /tv.json, within the limits. */
async function checkPictures(t: TestApp, d: SceneDocument) {
  for (const url of new Set(allItems(d).flatMap((i) => (i.type === "image" ? [i.url] : [])))) {
    if (url.startsWith("/__bargames/")) continue;
    assert.ok(!url.startsWith("/"), `${url} must be relative, to work under /menu/`);
    const r = await fetch(new URL(url, t.url + "/tv.json"), { redirect: "manual" });
    assert.equal(r.status, 200, url);
    const body = Buffer.from(await r.arrayBuffer());
    const m = await sharp(body).metadata();
    assert.ok(m.format === "jpeg" || m.format === "png", `${url} is ${m.format}`);
    assert.equal(r.headers.get("content-type"), `image/${m.format}`);
    assert.ok(m.width! <= 1920 && m.height! <= 1080 && body.length <= MAX_SCENE_BYTES, `${url}: ${m.width}x${m.height}, ${body.length} bytes`);
  }
}

describe("scene, standalone", () => {
  let t: TestApp;
  let token: string;
  before(async () => {
    t = await startApp({ gameName: "Kava Menu" });
    token = await t.login();
  });
  after(() => t.stop());

  test("no slides: coming soon, no QR code", async () => {
    const d = await sceneOf(t);
    assert.deepEqual(texts(d), ["Kava Menu", "Menu coming soon"]);
    assert.equal(d.overlay, undefined);
  });

  test("the slides that are on, in order, as pictures a TV can load", async () => {
    const noise = await sharp(randomBytes(1600 * 900 * 3), { raw: { width: 1600, height: 900, channels: 3 } }).png().toBuffer();
    assert.ok(noise.length > MAX_SCENE_BYTES);
    const ids: string[] = [];
    for (const [img, type] of [
      [await makeImage(1600, 900), "image/jpeg"],
      [await makeImage(1280, 720, "webp"), "image/webp"],
      [noise, "image/png"],
      [await makeImage(640, 360), "image/jpeg"],
    ] as const) {
      const r = (await (await t.upload(img, "x", token, type)).json()) as { value: { id: string } };
      ids.push(r.value.id);
    }
    await t.send("PATCH", `/api/admin/slides/${ids[0]}`, { durationSec: 25 }, token);
    await t.send("PATCH", `/api/admin/slides/${ids[3]}`, { hidden: true }, token);
    const d = await sceneOf(t);
    const urls = fullPictures(d);
    assert.deepEqual(urls.map((u) => ids.findIndex((id) => u.includes(id))), [0, 1, 2]);
    assert.match(urls[0], /^slides\//);
    assert.match(urls[1], /^scene-slides\/.*\.webp\.jpg$/);
    assert.match(urls[2], /^scene-slides\/.*\.png\.jpg$/);
    assert.deepEqual(d.slides.map((s) => s.seconds), [25, 10, 10]);
    await checkPictures(t, d);

    // Deleting a slide deletes its copy.
    const copy = path.join(t.dataDir, decodeURIComponent(urls[1]).replace("scene-slides", "scene"));
    assert.ok(existsSync(copy));
    await t.send("DELETE", `/api/admin/slides/${ids[1]}`, null, token);
    for (let i = 0; i < 50 && existsSync(copy); i++) await new Promise((r) => setTimeout(r, 20));
    assert.ok(!existsSync(copy));
    assert.equal(fullPictures(await sceneOf(t)).length, 2);
  });

  test("an unchanged scene is a 304; an edit isn't", async () => {
    const tag = (await t.get("/tv.json")).headers.get("etag")!;
    const again = () => fetch(t.url + "/tv.json", { headers: { "if-none-match": tag } });
    assert.equal((await again()).status, 304);
    await t.send("PUT", "/api/admin/settings", { defaultDurationSec: 20 }, token);
    assert.equal((await again()).status, 200);
  });

  test("weather slide, date and corner weather, and a clock", async () => {
    const weather = { location: { latitude: 35.6, longitude: -82.55, label: "Asheville" }, mode: "slides", every: 2 };
    for (const forecast of ["hours", "days"]) {
      for (const position of ["top-left", "bottom-right"]) {
        await t.send("PUT", "/api/admin/settings", { weather: { ...weather, forecast }, overlay: { time: true, date: true, weather: true, position } }, token);
        const d = await sceneOf(t);
        const all = texts(d);
        assert.ok(all.includes("Asheville") && all.includes("Partly cloudy") && all.includes("61°F"), all.join("|"));
        assert.ok(all.includes(forecast === "hours" ? "5 PM" : "Thursday"));
        const clock = allItems(d).find((i) => i.type === "clock");
        assert.ok(clock?.type === "clock" && clock.zone === undefined && clock.time! >= 0 && clock.time! < 86400);
        assert.equal(d.slides.find((s) => s.id === "weather")?.every, undefined);
        await checkPictures(t, d);
      }
    }
  });

  test("unknown pictures are 404", async () => {
    for (const p of ["/scene-icons/clear-day-999.png", "/scene-icons/x.png", "/scene-slides/none.jpg"]) assert.equal((await t.get(p)).status, 404, p);
    assert.equal((await t.get("/scene-slides/..%2fslides.json")).status, 403);
  });
});

describe("scene, level 2 (SDK 0.36.0)", () => {
  const NOW = Date.UTC(2026, 11, 24, 20, 0);
  const slide = (i: number, over: Partial<PublicSlide> = {}): PublicSlide => ({ id: `slide-${String(i).padStart(6, "0")}`, url: `/slides/${i}.jpg`, width: 1920, height: 1080, title: "", durationSec: 10, schedule: null, transition: "crossfade", hours: null, ...over });
  const hour = { time: "2026-12-24T17:00", temp: 61, code: 2, isDay: true, precipChance: 10 };
  const day = { date: "2026-12-25", high: 65, low: 40, code: 2 };
  const data = { label: "Asheville 🍺", units: "imperial", now: { temp: 61, feelsLike: 60, code: 2, isDay: true, wind: 5 }, hours: Array(5).fill(hour), days: Array(4).fill(day) };
  const build = (n: number, weather: [string, number] | null, over: object = {}, slides = Array.from({ length: n }, (_, i) => slide(i))) => {
    const playlist = {
      name: "Kava 🍹 Menu", slides, defaultDurationSec: 10, transition: "crossfade", timezone: "America/New_York", hours: null,
      weather: weather && { mode: weather[0], every: weather[1], durationSec: 15, forecast: "hours", data },
      overlay: { time: true, date: true, position: "top-right", hour24: false, weather: { now: data.now, units: "imperial" } },
      ...over,
    } as unknown as Playlist;
    const doc = buildScene({ playlist, colors: sceneColors(null), playUrl: "https://play.example", pictures: new Map(slides.map((s) => [s.id, s.url.slice(1)])), now: NOW });
    const raw = JSON.stringify(sceneForWire(doc, NOW));
    const c = checkScene(JSON.parse(raw), raw);
    assert.deepEqual([c.errors, c.warnings], [[], []], `${n} slides, weather ${weather}`);
    return doc;
  };

  test("the weather on its own timer, and every slide named and needing its picture", () => {
    const d = build(3, ["minutes", 10]);
    assert.deepEqual(d.slides.filter((s) => s.every).map((s) => [s.id, s.every, s.seconds]), [["weather", 10, 15]]);
    assert.equal(new Set(d.slides.map((s) => s.id)).size, d.slides.length);
    for (const s of d.slides) if (!s.every) assert.ok(s.items[0].type === "image" && s.items[0].required);
  });

  test("valid and within the size limit for any menu, with every slide in it", () => {
    for (const n of [0, 1, 2, 59, 60, 100, 190, 199]) {
      for (const w of [null, ["minutes", 1], ["minutes", 240], ["slides", 1], ["slides", 7], ["slides", 100]] as ([string, number] | null)[]) {
        const d = build(n, w);
        const at = `${n} slides, weather ${w}`;
        assert.equal(new Set(d.slides.flatMap((s) => s.items).flatMap((i) => (i.type === "image" && i.w === 1920 ? [i.url] : []))).size, n, at);
        assert.equal(d.slides.some((s) => s.id === "weather"), !!w, at);
      }
    }
    assert.equal(build(200, null).slides.length, 200);
  });

  test("each slide's own transition", () => {
    const d = build(2, null, {}, [slide(1, { transition: "none" }), slide(2, { transition: "zoom" })]);
    assert.deepEqual(d.slides.map((s) => s.transition), ["none", "fade"]);
  });

  test("an app too old for the clock draws no empty box", () => {
    const d = build(1, null, { overlay: { time: true, date: false, position: "top-left", hour24: true, weather: null } });
    assert.deepEqual(d.slides[0].items.map((i) => i.type), ["image", "grid", "clock"]);
  });

  test("captions stay clear of the QR code and the corner readout", () => {
    for (const position of ["top-left", "top-right", "bottom-left", "bottom-right"]) {
      const d = build(1, null, { overlay: { time: true, date: true, position, hour24: false, weather: null } });
      const c = d.captions!;
      for (const i of [...d.overlay!, ...d.slides[0].items.slice(1)]) {
        if (!("w" in i) || !("h" in i) || !i.w || !i.h) continue;
        assert.ok(i.x + i.w <= c.x || i.x >= c.x + c.w || i.y + i.h <= c.y || i.y >= c.y + c.h, `${position}: over ${i.type}`);
      }
    }
  });
});

test("a transparent picture stays a PNG, even a heavy one", async () => {
  const heavy = await sharp(randomBytes(1920 * 1080 * 4), { raw: { width: 1920, height: 1080, channels: 4 } }).png().toBuffer();
  const r = await sceneCopy(heavy);
  assert.equal(r.ext, "png");
  assert.ok(r.data.length <= MAX_SCENE_BYTES, String(r.data.length));
});

describe("scene, on a box", () => {
  let core: http.Server;
  let t: TestApp;
  let changed = 0;
  before(async () => {
    core = http.createServer((req, res) => {
      if (req.url === "/internal/scene-changed" || (req.method === "POST" && req.url?.includes("scene"))) {
        changed++;
        return void res.writeHead(204).end();
      }
      if (req.url !== "/internal/venue") return void res.writeHead(404).end();
      const theme = { colors: { background: "#0b2a2a", surface: "#12403f", text: "#f2fffd", primary: "#ff4fa3", accent: "not a color" } };
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          protocol: 1,
          venue: { name: "Test Bar", theme, playUrl: "https://play.testbar.example", timezone: "America/Los_Angeles" },
          game: { id: "menu", displayName: "Menu at Test Bar", theme },
          standalone: false,
          generatedAt: new Date().toISOString(),
        }),
      );
    });
    await new Promise<void>((r) => core.listen(0, "127.0.0.1", r));
    t = await startApp({ coreUrl: `http://127.0.0.1:${(core.address() as AddressInfo).port}`, token: TOKEN, sceneWatchMs: 50 });
  });
  after(async () => {
    await t.stop();
    core.closeAllConnections();
    await new Promise((r) => core.close(r));
  });
  const settle = () => new Promise((r) => setTimeout(r, 400));

  test("the venue's colors, and the QR code drawn by the box", async () => {
    const d = await sceneOf(t);
    assert.equal(d.background, "#0b2a2a");
    assert.ok(d.overlay?.some((i) => i.type === "image" && i.url.startsWith("/__bargames/qr.png?d=https%3A%2F%2Fplay.testbar.example")));
  });

  test("an edit tells the box, once, even when a TV fetched it first", async () => {
    await sceneOf(t);
    await settle();
    changed = 0;
    await settle();
    assert.equal(changed, 0, "nothing changed");
    const token = ((await (await fetch(t.url + "/api/admin/trusted", { method: "POST", headers: STAFF })).json()) as { token: string }).token;
    await t.upload(await makeImage(800, 450), "a.jpg", token);
    await sceneOf(t);
    await settle();
    assert.equal(changed, 1);
    assert.equal(fullPictures(await sceneOf(t)).length, 1);
  });
});
