import { test } from "node:test";
import assert from "node:assert/strict";

import {
  AUTOPOST_BLOCKED_PLATFORMS,
  autopostBlocked,
  assertAutopostAllowed,
  AutopostBlockedError,
} from "./autopostKillSwitch.js";

const withEnv = (value, fn) => {
  const prev = process.env.AUTOPOST_UNBLOCK;
  if (value == null) delete process.env.AUTOPOST_UNBLOCK; else process.env.AUTOPOST_UNBLOCK = value;
  try { return fn(); } finally {
    if (prev == null) delete process.env.AUTOPOST_UNBLOCK; else process.env.AUTOPOST_UNBLOCK = prev;
  }
};

test("the five platforms DrJ named are stopped by default", () => {
  withEnv(null, () => {
    assert.deepEqual([...AUTOPOST_BLOCKED_PLATFORMS].sort(), ["facebook", "instagram", "threads", "x", "youtube"]);
    for (const p of AUTOPOST_BLOCKED_PLATFORMS) {
      assert.equal(autopostBlocked(p), true, p);
      assert.throws(() => assertAutopostAllowed(p), AutopostBlockedError);
    }
    assert.equal(autopostBlocked("YouTube"), true, "case-insensitive");
  });
});

test("Bluesky is left as it is, and unnamed platforms are untouched", () => {
  withEnv(null, () => {
    for (const p of ["bluesky", "linkedin", "pinterest", "tiktok"]) {
      assert.equal(autopostBlocked(p), false, p);
      assert.doesNotThrow(() => assertAutopostAllowed(p));
    }
  });
});

test("AUTOPOST_UNBLOCK lifts only the platforms it names", () => {
  withEnv("facebook, Threads", () => {
    assert.equal(autopostBlocked("facebook"), false);
    assert.equal(autopostBlocked("threads"), false);
    assert.equal(autopostBlocked("x"), true);
    assert.equal(autopostBlocked("youtube"), true);
  });
  withEnv("true", () => assert.equal(autopostBlocked("x"), true, "a truthy value is not a platform"));
});

test("the client post functions refuse before any network call", async () => {
  withEnv(null, () => {});
  const realFetch = globalThis.fetch;
  let called = 0;
  globalThis.fetch = async () => { called++; throw new Error("network must not be reached"); };
  try {
    const { postToFacebook } = await import("./facebookClient.js");
    const { postToInstagram } = await import("./instagramClient.js");
    const { postToThreads } = await import("./threadsClient.js");
    const { postToX } = await import("./xClient.js");
    const { uploadToYouTube } = await import("./youtubeClient.js");
    await assert.rejects(postToFacebook({ text: "t" }), { code: "AUTOPOST_BLOCKED", platform: "facebook" });
    await assert.rejects(postToInstagram({ text: "t", imageUrl: "u" }), { code: "AUTOPOST_BLOCKED", platform: "instagram" });
    await assert.rejects(postToThreads({ text: "t" }), { code: "AUTOPOST_BLOCKED", platform: "threads" });
    await assert.rejects(postToX({ text: "t" }), { code: "AUTOPOST_BLOCKED", platform: "x" });
    await assert.rejects(uploadToYouTube({ filePath: "/nope" }), { code: "AUTOPOST_BLOCKED", platform: "youtube" });
    assert.equal(called, 0);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("the social cycle declines stopped platforms as a healthy skip", async () => {
  const { runPlatformCycle, socialCycleFailure } = await import("./socialPublisher.js");
  for (const p of ["threads", "facebook", "instagram"]) {
    const r = await runPlatformCycle(p, { dryRun: true });
    assert.equal(r.reason, "stopped_by_drj", p);
  }
  const out = {
    threads: { platform: "threads", posted: false, reason: "stopped_by_drj" },
    facebook: { platform: "facebook", posted: false, reason: "stopped_by_drj" },
    instagram: { platform: "instagram", posted: false, reason: "stopped_by_drj" },
  };
  assert.equal(socialCycleFailure(out).uniform, false, "a stop must not page as a failure");
});

test("the X headline-card cycle stops before posting", async () => {
  const { runXTextCycle } = await import("./xTextPoster.js");
  let posted = 0;
  const r = await runXTextCycle({ deps: { _postToX: async () => { posted++; return {}; } } });
  assert.equal(r.status, "stopped");
  assert.equal(posted, 0);
});
