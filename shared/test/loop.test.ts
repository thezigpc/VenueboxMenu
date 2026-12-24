import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { loopItems, type Playlist, type PublicSlide, type Schedule } from "../src/index.js";

const slide = (id: string, over: Partial<PublicSlide> = {}): PublicSlide => ({ id, url: `/slides/${id}.jpg`, width: 1920, height: 1080, title: id, durationSec: 10, schedule: null, transition: "crossfade", hours: null, ...over });
const weather = (mode: "minutes" | "slides", every: number) => ({ mode, every, durationSec: 15, forecast: "hours", data: {} }) as unknown as Playlist["weather"];
const list = (n: number, w: Playlist["weather"] = null, over: Partial<PublicSlide> = {}) => ({ slides: Array.from({ length: n }, (_, i) => slide(`s${i + 1}`, over)), timezone: "UTC", hours: null, weather: w, defaultDurationSec: 10 });
const show = (p: ReturnType<typeof list>, max = 60) => loopItems(p, 0, max).map((i) => (i.kind === "slide" ? i.slide.id.slice(1) : i.kind[0]).toString());

describe("the rotation as a list to loop", () => {
  test("no weather: the slides in order, once", () => assert.deepEqual(show(list(3)), ["1", "2", "3"]));

  test("weather every 2 slides over 3 slides: loops until it lines up", () => {
    assert.deepEqual(show(list(3, weather("slides", 2))), ["1", "2", "w", "3", "1", "w", "2", "3", "w"]);
  });

  test("weather every N minutes: on its own timer, after the passes that fill the interval", () => {
    const items = loopItems(list(3, weather("minutes", 2)), 0, 200);
    assert.equal(items.map((i) => (i.kind === "slide" ? i.slide.id.slice(1) : "w")).join(""), "123123123123w"); // 105 s between
    assert.deepEqual(items.map((i) => i.every), [...Array(12).fill(undefined), 2]);
  });

  test("weather every N slides has no timer", () => {
    assert.ok(loopItems(list(3, weather("slides", 2)), 0, 200).every((i) => i.every === undefined));
  });

  test("a single slide, or none, stays up between weathers", () => {
    const seconds = (n: number, every: number) => loopItems(list(n, weather("minutes", every)), 0, 200).map((i) => [i.kind, i.durationMs / 1000, i.every]);
    assert.deepEqual(seconds(1, 10), [["slide", 585, undefined], ["weather", 15, 10]]);
    assert.deepEqual(seconds(1, 90), [["slide", 3600, undefined], ["weather", 15, 90]]);
    assert.deepEqual(seconds(0, 10), [["empty", 585, undefined], ["weather", 15, 10]]);
  });

  test("a big menu: all of it, with the timed weather among the slides an older app reads", () => {
    const r = show(list(150, weather("minutes", 10)), 200);
    assert.equal(r.length, 151);
    assert.equal(r.indexOf("w"), 59);
    assert.deepEqual(r.filter((x) => x !== "w"), Array.from({ length: 150 }, (_, i) => String(i + 1)));
  });

  test("a long interval: as many whole passes as an older app reads, then the weather", () => {
    const r = show(list(8, weather("minutes", 60)), 200);
    assert.equal(r.length, 7 * 8 + 1);
    assert.equal(r.at(-1), "w");
    assert.equal(r.filter((x) => x === "8").length, 7);
  });

  test("never over the limit, every slide in it equally often, for any menu", () => {
    for (let n = 1; n <= 59; n++) {
      for (const w of [weather("minutes", 1), weather("minutes", 10), weather("slides", 1), weather("slides", 7), weather("slides", 100)]) {
        const items = loopItems(list(n, w), 0, 60);
        const at = `${n} slides, ${w!.mode} ${w!.every}`;
        assert.ok(items.length <= 60, `${at}: ${items.length}`);
        assert.ok(items.some((i) => i.kind === "weather"), `${at}: no weather`);
        const time = new Map<string, number>();
        for (const i of items) if (i.kind === "slide") time.set(i.slide.id, (time.get(i.slide.id) ?? 0) + i.durationMs);
        assert.equal(time.size, n, at);
        assert.equal(new Set(time.values()).size, 1, `${at}: uneven`);
      }
    }
  });

  test("more slides than fit: the first ones", () => {
    assert.equal(show(list(80)).length, 60);
    assert.equal(show(list(80, weather("minutes", 10))).filter((x) => x === "w").length, 1);
  });

  test("only slides on now; none: coming soon", () => {
    const never: Schedule = { days: [3], start: null, end: null }; // 1970-01-01 was a Thursday
    const p = list(3);
    p.slides[1].schedule = never;
    assert.deepEqual(show(p), ["1", "3"]);
    assert.deepEqual(show(list(2, null, { schedule: never })), ["e"]);
    assert.deepEqual(show(list(0, weather("slides", 2))), ["e", "w"]);
  });
});
