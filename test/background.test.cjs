const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const HOUR = 60 * 60 * 1000;
const marked = { status: 200, ok: true, json: async () => [{ segment: [10, 40], category: "sponsor" }] };
const unmarked = { status: 404, ok: false };
const broken = { status: 503, ok: false };

// Loads the real service worker with a stand-in for Chrome, the network and the clock.
function start() {
  const state = { store: {}, now: 1e12, response: unmarked, requests: 0 };
  let listener;
  const context = {
    importScripts: () => {},
    SponsorDetector: { detectByKeywords: () => [] },
    encodeURIComponent,
    Date: { now: () => state.now },
    AbortSignal: { timeout: (ms) => ({ ms }) },
    fetch: async (url, options) => {
      state.requests += 1;
      if (state.response === "hang") return new Promise((_, reject) => setTimeout(() => reject(new Error("timed out")), options.signal.ms / 1000));
      if (state.response instanceof Error) throw state.response;
      return state.response;
    },
    chrome: {
      runtime: { onMessage: { addListener: (fn) => { listener = fn; } }, onInstalled: { addListener: () => {} } },
      action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
      storage: { local: {
        get: async (keys) => Array.isArray(keys)
          ? Object.fromEntries(keys.filter((key) => key in state.store).map((key) => [key, state.store[key]]))
          : { ...keys, ...state.store },
        set: async (values) => { Object.assign(state.store, structuredClone(values)); }
      } }
    }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../background.js"), "utf8"), context);
  state.open = (force = false) => new Promise((reply) =>
    listener({ type: "analyze", videoId: "abc", transcript: null, channelName: "Show", force }, { tab: { id: 1 } }, reply));
  return state;
}

test("rechecks an unmarked video after an hour, not before", async () => {
  const app = start();
  assert.equal((await app.open()).segments.length, 0);
  app.response = marked;
  app.now += HOUR / 2;
  assert.equal((await app.open()).segments.length, 0);
  assert.equal(app.requests, 1);
  app.now += HOUR;
  assert.equal((await app.open()).segments.length, 1);
});

test("asks again on the next visit when the lookup failed", async () => {
  for (const failure of [broken, new Error("offline")]) {
    const app = start();
    app.response = failure;
    assert.equal((await app.open()).segments.length, 0);
    app.response = marked;
    assert.equal((await app.open()).segments.length, 1);
  }
});

test("gives up on a lookup that never answers, then asks again", async () => {
  const app = start();
  app.response = "hang";
  assert.equal((await app.open()).segments.length, 0);
  app.response = marked;
  assert.equal((await app.open()).segments.length, 1);
});

test("keeps known sponsor reads when a later lookup fails", async () => {
  const app = start();
  app.response = marked;
  await app.open();
  app.response = broken;
  assert.equal((await app.open(true)).segments.length, 1);
});

test("replaces empty results saved by older versions", async () => {
  const app = start();
  Object.assign(app.store, { v2_seg_abc: [], v2_seg_abc_source: "keywords" });
  app.response = marked;
  assert.equal((await app.open()).segments.length, 1);
});

test("counts a video's sponsor reads once", async () => {
  const app = start();
  app.response = marked;
  await app.open();
  await app.open();
  await app.open(true);
  app.now += 8 * 24 * HOUR;
  await app.open();
  assert.equal(app.store.totalAdsSkipped, 1);
  assert.equal(app.store.totalSecondsSaved, 30);
});
