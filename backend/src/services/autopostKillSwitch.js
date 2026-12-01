// autopostKillSwitch.js — DrJ, 1 Dec 2026: "stop all auto generated posts being
// posted on X, FB, Insta, YT and Threads. Leave Bluesky for now as it is."
//
// WHY A CODE-LEVEL BLOCK, NOT A FLAG FLIP. Automated posting reaches those five
// platforms through at least six paths (the article-card social cycle, which
// runs from a host crontab and posts whenever credentials are present; the X
// headline-card cycle; the Shorts autopost loop and its cross-posts; the video
// publish-and-approve cycle; the GitHub-Actions render worker's publish route;
// the long-form loop). Their switches live in the VPS env, which cannot be read
// or changed from a checkout, and the X text flag was already found posting
// while documented as unset. A flag that defaults to "on when credentials
// exist" cannot be trusted to be off. So the block sits where every one of
// those paths has to pass: the platform client's post function, and it is ON
// by default with nothing in prod's env able to turn it off by accident.
//
// What it does NOT block:
//   - Bluesky (explicitly left as it is).
//   - LinkedIn, Pinterest and TikTok (not named in the decision).
//   - Radio live broadcasts (YouTube / X Live streams run from the Mac mini by
//     separate code, not through these clients).
//   - Read calls: stats, channel info, token checks, privacy changes.
//   - A person posting by hand with scripts/manualPost.mjs, which marks its own
//     process as manual. A manual post is not an auto-generated one.
//
// Unblocking a platform is DrJ's decision (a new public post type is on the
// stop list). The env override exists only so that decision does not need a
// deploy: AUTOPOST_UNBLOCK=facebook,threads (comma-separated platform names).

export const AUTOPOST_BLOCKED_PLATFORMS = Object.freeze(["x", "facebook", "instagram", "youtube", "threads"]);

let manualProcess = false;

/** Called ONLY by a human-run script (scripts/manualPost.mjs). Never by server code. */
export function markManualPostProcess() {
  manualProcess = true;
}

function unblockedByEnv() {
  return new Set(
    String(process.env.AUTOPOST_UNBLOCK || "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );
}

/** True when an automated post to `platform` must not be sent. */
export function autopostBlocked(platform) {
  const p = String(platform || "").toLowerCase();
  if (!AUTOPOST_BLOCKED_PLATFORMS.includes(p)) return false;
  if (manualProcess) return false;
  return !unblockedByEnv().has(p);
}

export class AutopostBlockedError extends Error {
  constructor(platform) {
    super(`autopost to ${platform} is stopped (DrJ, 1 Dec 2026) — nothing was sent`);
    this.name = "AutopostBlockedError";
    this.code = "AUTOPOST_BLOCKED";
    this.platform = platform;
  }
}

/** Throws AutopostBlockedError before anything is sent to a stopped platform. */
export function assertAutopostAllowed(platform) {
  if (autopostBlocked(platform)) throw new AutopostBlockedError(platform);
}
