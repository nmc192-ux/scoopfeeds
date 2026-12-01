// YouTube Data API v3 client — video upload for Shorts.
//
// Required env vars:
//   YOUTUBE_CLIENT_ID      — OAuth2 client ID (Google Cloud Console)
//   YOUTUBE_CLIENT_SECRET  — OAuth2 client secret
//   YOUTUBE_REFRESH_TOKEN  — long-lived refresh token (one-time browser auth)
//
// Optional env vars:
//   YOUTUBE_PRIVACY        — "public" (default) | "unlisted" | "private"
//   YOUTUBE_CHANNEL_ID     — if absent, the API uses the authed account's default channel
//
// One-time setup (run locally, NOT on the server):
//   1. Go to Google Cloud Console → APIs & Services → Credentials
//   2. Create an "OAuth 2.0 Client ID" (Desktop App type)
//   3. Download the client_secret JSON → note client_id + client_secret
//   4. Enable "YouTube Data API v3" for the project
//   5. Run: node scripts/youtube-auth.mjs to get the refresh token
//   6. Set all three env vars in Hostinger → redeploy

import { assertAutopostAllowed } from "./autopostKillSwitch.js";
import { readFileSync, existsSync, writeFileSync, mkdirSync } from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { logger } from "./logger.js";
import { isTokenFresh } from "./tokenCache.js";

const __dirname    = path.dirname(fileURLToPath(import.meta.url));
const BACKEND_ROOT = path.resolve(__dirname, "../..");

// Token cache — persist alongside other social tokens so a redeploy doesn't
// lose the access token mid-upload and force another refresh immediately.
const PERSIST_DIR  = process.env.SCOOP_PERSISTENT_DATA_DIR
  ? path.resolve(process.env.SCOOP_PERSISTENT_DATA_DIR)
  : path.join(BACKEND_ROOT, "data");
const TOKEN_PATH   = path.join(PERSIST_DIR, "youtube-token.json");

const TOKEN_URL   = "https://oauth2.googleapis.com/token";
const UPLOAD_BASE = "https://www.googleapis.com/upload/youtube/v3/videos";
const API_BASE    = "https://www.googleapis.com/youtube/v3";

// Lazy getters so env vars read at call time (Hostinger injects them before
// the server starts, but hot-reload in dev populates them mid-process).
const getClientId     = () => (process.env.YOUTUBE_CLIENT_ID     || "").trim();
const getClientSecret = () => (process.env.YOUTUBE_CLIENT_SECRET || "").trim();
const getRefreshToken = () => (process.env.YOUTUBE_REFRESH_TOKEN || "").trim();
const getPrivacy      = () => (process.env.YOUTUBE_PRIVACY       || "public").trim();

export function isYouTubeConfigured() {
  return Boolean(getClientId() && getClientSecret() && getRefreshToken());
}

// ─── Token management ────────────────────────────────────────────────────────

let _cached = null; // { accessToken, expiresAt }

function _readCached() {
  // THE IN-MEMORY HIT IS EXPIRY-CHECKED TOO. It used to be a bare
  // `if (_cached) return _cached`, so once this process refreshed once it
  // pinned that access token forever — and YouTube's last an hour. The disk
  // branch below always checked, and _getAccessToken always computed
  // `expiresAt` correctly; the value was simply never read on this path.
  //
  // The symptom was split by process lifetime: the long-running worker 401'd on
  // every upload while getChannelInfo in a throwaway container succeeded,
  // because a fresh module scope falls through to the disk read. That looks
  // exactly like a bad credential and is not one.
  if (isTokenFresh(_cached)) return _cached;
  // Drop the stale entry rather than leaving it to be re-tested on every call,
  // and so the disk read below can install a token another process refreshed.
  _cached = null;
  try {
    if (!existsSync(TOKEN_PATH)) return null;
    const raw = JSON.parse(readFileSync(TOKEN_PATH, "utf8"));
    if (isTokenFresh(raw)) {
      _cached = raw;
      return raw;
    }
  } catch {}
  return null;
}

function _writeCached(tok) {
  _cached = tok;
  try {
    if (!existsSync(PERSIST_DIR)) mkdirSync(PERSIST_DIR, { recursive: true });
    writeFileSync(TOKEN_PATH, JSON.stringify(tok, null, 2), { mode: 0o600 });
  } catch (e) {
    logger.warn(`youtubeClient: failed to cache token: ${e.message}`);
  }
}

async function _getAccessToken() {
  const cached = _readCached();
  if (cached) return cached.accessToken;

  const res = await fetch(TOKEN_URL, {
    method:  "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id:     getClientId(),
      client_secret: getClientSecret(),
      refresh_token: getRefreshToken(),
      grant_type:    "refresh_token",
    }).toString(),
  });
  const body = await res.json();
  if (!res.ok || !body.access_token) {
    const msg = body.error_description || body.error || JSON.stringify(body).slice(0, 200);
    throw new Error(`YouTube token refresh failed: ${msg}`);
  }
  const tok = {
    accessToken: body.access_token,
    expiresAt:   Date.now() + (body.expires_in - 60) * 1000, // subtract 60s buffer
  };
  _writeCached(tok);
  return tok.accessToken;
}

// ─── Video upload ─────────────────────────────────────────────────────────────
//
// Uploads a local MP4 file to YouTube using the resumable upload protocol.
// Returns { videoId, videoUrl, title }.
//
// Params:
//   filePath    — absolute path to the .mp4 file
//   title       — video title (max 100 chars)
//   description — video description (max 5000 chars)
//   tags        — string[] (up to 500 chars total)
//   category    — numeric YouTube category ID (default 25 = News & Politics)
//   isShort     — if true, appends #Shorts to description
//   containsSyntheticMedia — the AI-content disclosure. Defaults to true, which
//                 is right for everything the pipeline renders; only a manual
//                 post of real, externally made footage sets it false.
//
export async function uploadToYouTube({ filePath, title, description = "", tags = [], category = 25, isShort = true,
  containsSyntheticMedia = true } = {}) {
  assertAutopostAllowed("youtube"); // DrJ, 1 Dec 2026 — see autopostKillSwitch.js
  if (!isYouTubeConfigured()) throw new Error("YouTube not configured (YOUTUBE_CLIENT_ID/SECRET/REFRESH_TOKEN missing)");
  if (!filePath || !existsSync(filePath)) throw new Error(`YouTube upload: file not found at ${filePath}`);

  const accessToken = await _getAccessToken();
  const fileBytes   = readFileSync(filePath);
  const fileSizeBytes = fileBytes.length;

  // Truncate to API limits
  const cleanTitle = String(title || "Scoop News").replace(/[<>]/g, "").slice(0, 99);
  let cleanDesc = String(description || "").slice(0, 4900);
  if (isShort) cleanDesc = (cleanDesc + "\n\n#Shorts #News #BreakingNews").slice(0, 5000);

  const metadata = {
    snippet: {
      title:       cleanTitle,
      description: cleanDesc,
      tags:        tags.slice(0, 30).map(t => String(t).slice(0, 30)),
      categoryId:  String(category),
    },
    status: {
      privacyStatus:           getPrivacy(),
      selfDeclaredMadeForKids: false,
      // Required AI-generated content disclosure (YouTube policy since 2024).
      containsSyntheticMedia:  containsSyntheticMedia !== false,
    },
  };

  // Step 1: initiate resumable upload — tells YouTube the file size + metadata.
  const initRes = await fetch(
    `${UPLOAD_BASE}?uploadType=resumable&part=snippet,status`,
    {
      method:  "POST",
      headers: {
        "Authorization":       `Bearer ${accessToken}`,
        "Content-Type":        "application/json",
        "X-Upload-Content-Type":   "video/mp4",
        "X-Upload-Content-Length": String(fileSizeBytes),
      },
      body: JSON.stringify(metadata),
    }
  );
  if (!initRes.ok) {
    const errBody = await initRes.text().catch(() => "");
    throw new Error(`YouTube initiate upload ${initRes.status}: ${errBody.slice(0, 300)}`);
  }
  const uploadUrl = initRes.headers.get("location");
  if (!uploadUrl) throw new Error("YouTube initiate upload: no Location header in response");

  // Step 2: stream the file bytes to the upload URI.
  const uploadRes = await fetch(uploadUrl, {
    method:  "PUT",
    headers: {
      "Content-Type":   "video/mp4",
      "Content-Length": String(fileSizeBytes),
    },
    body: fileBytes,
  });
  const uploadBody = await uploadRes.json().catch(() => ({}));

  // 200 or 201 = success.
  if (uploadRes.status !== 200 && uploadRes.status !== 201) {
    const msg = uploadBody?.error?.message || JSON.stringify(uploadBody).slice(0, 300);
    throw new Error(`YouTube upload failed (${uploadRes.status}): ${msg}`);
  }

  const videoId  = uploadBody.id;
  if (!videoId) throw new Error("YouTube upload: response missing video ID");
  const videoUrl = `https://www.youtube.com/shorts/${videoId}`;

  logger.info(`📺 YouTube Shorts uploaded: ${videoId} — "${cleanTitle}"`);
  return { videoId, videoUrl, title: cleanTitle };
}

// ─── Custom thumbnail ─────────────────────────────────────────────────────────
//
// ⚠️ QUOTA: thumbnails.set COSTS ~50 UNITS PER VIDEO, against the SAME
// 10,000/day budget that the 1,600-unit upload and the YouTube INGESTION
// search calls draw on (see the quota note at videoAutopost.js's
// isQuotaExceeded). 50 is small beside 1,600 — roughly 3% on top of each
// published short — so at the current one-or-two-a-day cadence this is noise,
// and it stays noise as long as the cadence does. It is listed here because
// the budget has already been exhausted once by ingestion, and the next person
// counting units should not have to rediscover what this call costs.
//
// NEVER THROWS. This runs AFTER the video is public: a thumbnail failure must
// leave the published video alone, not flip a row whose upload succeeded. The
// caller gets false and a log line.
export async function setYouTubeThumbnail({ videoId, filePath }) {
  if (!isYouTubeConfigured()) { logger.warn("📺 thumbnail: YouTube not configured"); return false; }
  if (!videoId) { logger.warn("📺 thumbnail: no videoId"); return false; }
  if (!filePath || !existsSync(filePath)) {
    logger.warn(`📺 thumbnail: file not found at ${filePath}`);
    return false;
  }
  try {
    const accessToken = await _getAccessToken();
    const bytes = readFileSync(filePath);
    const res = await fetch(
      `https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${encodeURIComponent(videoId)}`,
      {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${accessToken}`,
          "Content-Type": filePath.endsWith(".png") ? "image/png" : "image/jpeg",
          "Content-Length": String(bytes.length),
        },
        body: bytes,
      }
    );
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      logger.warn(`📺 thumbnail: set failed ${res.status} — ${body.slice(0, 200)}`);
      return false;
    }
    logger.info(`📺 thumbnail set on ${videoId} (${(bytes.length / 1024).toFixed(0)} KB, ~50 quota units)`);
    return true;
  } catch (err) {
    logger.warn(`📺 thumbnail: set threw — ${String(err.message).slice(0, 160)}`);
    return false;
  }
}

// ─── Video metrics ────────────────────────────────────────────────────────────
// Fetch view/like/comment counts for one or more video IDs.
// Called by the scheduler to populate the video_metrics table and feed back
// into the content ranking model (high-performing topics get more coverage).
//
// Returns an array of { videoId, views, likes, comments, favorites }.
export async function getVideoStats(videoIds) {
  if (!isYouTubeConfigured() || !videoIds?.length) return [];
  const accessToken = await _getAccessToken();
  const ids = (Array.isArray(videoIds) ? videoIds : [videoIds]).slice(0, 50).join(",");
  const res = await fetch(
    `${API_BASE}/videos?part=statistics&id=${encodeURIComponent(ids)}`,
    { headers: { "Authorization": `Bearer ${accessToken}` } }
  );
  const body = await res.json();
  if (!res.ok) throw new Error(`YouTube getVideoStats: ${body.error?.message || res.status}`);
  return (body.items || []).map(item => ({
    videoId:   item.id,
    views:     parseInt(item.statistics?.viewCount    || "0", 10),
    likes:     parseInt(item.statistics?.likeCount    || "0", 10),
    comments:  parseInt(item.statistics?.commentCount || "0", 10),
    favorites: parseInt(item.statistics?.favoriteCount|| "0", 10),
  }));
}

// ─── Channel info ─────────────────────────────────────────────────────────────

export async function getChannelInfo() {
  if (!isYouTubeConfigured()) return null;
  const accessToken = await _getAccessToken();
  const res = await fetch(`${API_BASE}/channels?part=snippet,statistics&mine=true`, {
    headers: { "Authorization": `Bearer ${accessToken}` },
  });
  const body = await res.json();
  const ch = body?.items?.[0];
  if (!ch) return null;
  return {
    channelId:    ch.id,
    title:        ch.snippet?.title,
    description:  ch.snippet?.description,
    customUrl:    ch.snippet?.customUrl,
    subscriberCount: ch.statistics?.subscriberCount,
    videoCount:   ch.statistics?.videoCount,
    viewCount:    ch.statistics?.viewCount,
  };
}

/**
 * Flip an uploaded video's privacy. Backs §6.3's unlist-recent recovery call.
 *
 * videos.update REPLACES the whole `status` part rather than patching it, so
 * the current status is read first and merged — sending privacyStatus alone
 * would silently clear madeForKids and the embeddable/licence fields, which
 * is a worse outcome than the incident being recovered from.
 *
 * Costs 50 quota units per call (read 1 + update 50) against the same
 * 10,000/day budget uploads and ingestion share — unlisting 5 is ~255 units,
 * which is affordable even late in a quota-exhausted day.
 */
export async function setYouTubePrivacy(videoId, privacyStatus = "private") {
  if (!isYouTubeConfigured()) throw new Error("YouTube not configured");
  if (!videoId) throw new Error("setYouTubePrivacy: videoId required");
  if (!["private", "unlisted", "public"].includes(privacyStatus)) {
    throw new Error(`setYouTubePrivacy: invalid privacyStatus ${privacyStatus}`);
  }
  const accessToken = await _getAccessToken();

  const getRes = await fetch(
    `https://www.googleapis.com/youtube/v3/videos?part=status&id=${encodeURIComponent(videoId)}`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (!getRes.ok) {
    throw new Error(`YouTube status read ${getRes.status}: ${(await getRes.text().catch(() => "")).slice(0, 300)}`);
  }
  const cur = (await getRes.json())?.items?.[0]?.status;
  if (!cur) throw new Error(`YouTube: no such video ${videoId}`);

  const res = await fetch("https://www.googleapis.com/youtube/v3/videos?part=status", {
    method: "PUT",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ id: videoId, status: { ...cur, privacyStatus } }),
  });
  if (!res.ok) {
    throw new Error(`YouTube privacy update ${res.status}: ${(await res.text().catch(() => "")).slice(0, 300)}`);
  }
  return { videoId, privacyStatus };
}

// ─── Captions ─────────────────────────────────────────────────────────────────
//
// captions.insert needs the `youtube.force-ssl` scope. The original token was
// minted with `youtube.upload` + `youtube.readonly` only, which is why every
// film so far shipped with the SRT uploaded by hand in Studio.
//
// Re-mint with `node scripts/youtube-auth.mjs` (it now requests force-ssl) and
// replace YOUTUBE_REFRESH_TOKEN. Until that happens every function below fails
// with a NAMED error rather than a bare 403 — a scope failure and a bad
// credential are indistinguishable from the status code alone, and this
// codebase has already paid for that ambiguity once.

export const CAPTIONS_SCOPE = "https://www.googleapis.com/auth/youtube.force-ssl";
const CAPTIONS_UPLOAD = "https://www.googleapis.com/upload/youtube/v3/captions";

/** Error thrown when the live token cannot reach a captions endpoint. */
export class YouTubeScopeError extends Error {
  constructor(message) {
    super(message);
    this.name = "YouTubeScopeError";
    this.missingScope = CAPTIONS_SCOPE;
  }
}

/**
 * Scopes actually granted to the current access token, straight from Google.
 *
 * Asked BEFORE uploading rather than inferred from a failure: captions.insert
 * costs 400 quota units whether it succeeds or 403s, and the budget is 10,000
 * a day shared with uploads and ingestion. tokeninfo is free.
 */
export async function getTokenScopes() {
  const accessToken = await _getAccessToken();
  const res = await fetch(
    `https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(accessToken)}`
  );
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`YouTube tokeninfo ${res.status}: ${JSON.stringify(body).slice(0, 200)}`);
  return String(body.scope || "").split(/\s+/).filter(Boolean);
}

/** True when the live token can write captions. Never throws — returns false. */
export async function hasCaptionScope() {
  try {
    return (await getTokenScopes()).includes(CAPTIONS_SCOPE);
  } catch {
    return false;
  }
}

/**
 * Upload an SRT as a caption track on an existing video.
 *
 * Params:
 *   videoId  — the target video
 *   filePath — absolute path to a .srt (YouTube sniffs the format from content)
 *   language — BCP-47 tag, default "en"
 *   name     — track name shown in the caption picker, default "English"
 *   isDraft  — true leaves the track unpublished; default false (live)
 *
 * Returns { captionId, videoId, language, name }.
 * Costs 400 quota units.
 */
export async function uploadCaptions({ videoId, filePath, language = "en", name = "English", isDraft = false } = {}) {
  if (!isYouTubeConfigured()) throw new Error("YouTube not configured");
  if (!videoId) throw new Error("uploadCaptions: videoId required");
  if (!filePath || !existsSync(filePath)) throw new Error(`uploadCaptions: file not found at ${filePath}`);

  if (!(await hasCaptionScope())) {
    throw new YouTubeScopeError(
      `YouTube captions need the ${CAPTIONS_SCOPE} scope, which this refresh token does not carry. ` +
      `Re-run backend/scripts/youtube-auth.mjs and replace YOUTUBE_REFRESH_TOKEN.`
    );
  }

  const accessToken = await _getAccessToken();
  const metadata = { snippet: { videoId, language, name, isDraft: Boolean(isDraft) } };

  // Hand-built multipart/related: the caption body is uploaded as bytes, so a
  // string template would corrupt any non-ASCII in the transcript.
  const boundary = `scoopfeeds-${Math.random().toString(36).slice(2)}`;
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n`),
    Buffer.from(JSON.stringify(metadata)),
    Buffer.from(`\r\n--${boundary}\r\nContent-Type: application/octet-stream\r\n\r\n`),
    readFileSync(filePath),
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);

  const res = await fetch(`${CAPTIONS_UPLOAD}?part=snippet&uploadType=multipart`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": `multipart/related; boundary=${boundary}`,
      "Content-Length": String(body.length),
    },
    body,
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = out?.error?.message || JSON.stringify(out).slice(0, 300);
    // A 403 that survived the scope preflight is something else — quota, or a
    // video the channel does not own. Say so instead of blaming the scope.
    throw new Error(`YouTube captions.insert ${res.status}: ${msg}`);
  }
  if (!out.id) throw new Error("YouTube captions.insert: response missing caption id");

  logger.info(`💬 YouTube captions uploaded for ${videoId}: ${out.id} (${language})`);
  return { captionId: out.id, videoId, language, name };
}
