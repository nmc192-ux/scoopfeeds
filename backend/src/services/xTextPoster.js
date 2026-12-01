// Auto-posting the X text queue.
//
// ─────────────────────────────────────────────────────────────────────────────
// WHAT WAS ALREADY HERE, AND WHY IT COULD NOT SIMPLY BE SWITCHED ON
//
// x_post_queue has generated X-ready text from published articles for months —
// 5,511 rows — and delivered it to the founder by email to paste by hand. That
// was a deliberate cost decision when the X API had no affordable write tier.
//
// Three things make "just post the queue" wrong:
//
//   1. EVERY SINGLE POST CARRIES A LINK. The composer appends
//      `https://scoopfeeds.com/article/…?utm_source=social_x`, which is correct
//      for a pasted post and ruinous for an automated one: X charges $0.20 for a
//      post containing a link against $0.015 without, and downranks it besides.
//      xClient.assertNoLink would refuse every one of them.
//
//   2. VOLUME. 785 posts were generated in a single day and 1,203 are pending.
//      Posting the backlog is a bill and a spam flag at once.
//
//   3. STALENESS. A six-hour-old take on a news story is worth nothing. The
//      backlog is not a queue to drain; it is a record of what was offered.
//
// So this posts a SMALL NUMBER OF FRESH items, with the link removed and the
// same one-or-two-tag rule the video captions use.

import { logger } from "./logger.js";
import { autopostBlocked } from "./autopostKillSwitch.js";
import {
  listFreshPendingXPosts, markXPostsPosted, countXTextPostsSince,
  getArticleEntitiesForTagging,
  getArticleById,
} from "../models/database.js";
import { isXConfigured, postToX, fitPost, xSafePublisher } from "./xClient.js";
import { hashtagsFor, withHashtags } from "./xHashtags.js";
import { ensureCard, isCardRendererReady } from "./cardRenderer.js";

/**
 * Automated headline cards to @scoop_feeds: category emoji, headline, a
 * "Source: <outlet>" line, and the rendered photo.
 *
 * Dr J, 10 Nov 2026: these stop. Off unless X_HEADLINE_CARDS_ENABLED is
 * exactly "1" or "true" — unset, "false", "0" and every other value stay off.
 * X_TEXT_POST_ENABLED=1 used to be the only switch and is no longer enough, so
 * a host file that still says 1 stays dark until this flag is set and the
 * worker is restarted.
 *
 * Film clips (videoAutopost.videoToX / VIDEO_X_ENABLED), manualPost.mjs, the
 * long-form publisher and the 09:00 email digest do not read this flag.
 */
export function xHeadlineCardsEnabled() {
  const v = String(process.env.X_HEADLINE_CARDS_ENABLED ?? "").trim().toLowerCase();
  return v === "1" || v === "true";
}

export const xTextEnabled = () =>
  xHeadlineCardsEnabled() && process.env.X_TEXT_POST_ENABLED === "1";

const MAX_PER_DAY = () => Math.max(0, Number.parseInt(process.env.X_TEXT_MAX_PER_DAY || "8", 10));
const MAX_AGE_HOURS = () => Math.max(1, Number.parseFloat(process.env.X_TEXT_MAX_AGE_HOURS || "6"));
const ARTICLES_PER_CYCLE = () => Math.max(1, Number.parseInt(process.env.X_TEXT_ARTICLES_PER_CYCLE || "2", 10));

/**
 * Remove the tracking link the composer added for the paste workflow.
 *
 * Deliberately targeted at OUR url rather than any link: a post whose text
 * genuinely quotes a URL is a different thing, and assertNoLink will refuse it
 * downstream rather than this silently rewriting it.
 */
/**
 * The composer's own hashtag block.
 *
 * xPostGenerator appends things like "#worldnews #global #ScoopFeeds" — three
 * tags, all generic, which is the measured worst case: 1-2 specific tags earn
 * ~21% over none, 3+ costs ~17%. They are removed and replaced with at most two
 * drawn from the headline (see xHashtags).
 */
export function stripComposerTags(text) {
  return String(text || "")
    // A line that is ONLY hashtags — one or more. The first version required
    // two, so a lone "#ScoopFeeds" survived, and because it sat AFTER the
    // composer's "…" it also hid the truncation from completeSentencesOnly and
    // pushed the Source line into the middle of the post. One stray tag broke
    // three things.
    .replace(/^[ \t]*(?:#[\w]+[ \t]*)+$/gim, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Keep only what the composer finished saying.
 *
 *   "Hired as a civil servant under the agency's workforce directive to
 *    restore core competencies by […]"
 *
 * That ellipsis was an invitation to click the link. With the link gone it is
 * an unfinished sentence and nothing else — DrJ's reading of the live feed was
 * "the story is incomplete and text is truncated", and this is the line that
 * causes it.
 *
 * Trims to the last COMPLETE sentence rather than dropping the whole block, so
 * a paragraph that happens to end mid-thought still contributes what it
 * actually said. Returns "" when nothing was finished — the caller drops that
 * part rather than publishing a fragment.
 */
export function completeSentencesOnly(text) {
  const t = String(text || "").trim();
  if (!/\[…\]|…\s*$|\.\.\.\s*$/.test(t)) return t;
  // Cut everything from the truncation marker onward, then back up to the last
  // sentence terminator. Quotes and brackets may follow the full stop.
  const upto = t.split(/\s*(?:\[…\]|…|\.\.\.)/)[0];
  const m = upto.match(/^[\s\S]*[.!?][")\]]?(?=\s|$)/);
  return (m ? m[0] : "").trim();
}

/**
 * Name the publisher.
 *
 * The composer never did: the link was the attribution. Reading these posts
 * standalone, "the majority do not mention the source of the story" — and for a
 * news account that is the credibility claim, not a footnote. xSafePublisher
 * strips a trailing TLD so "Investing.com" does not read as a link to X's
 * biller.
 */
export function addSource(text, publisher) {
  const who = xSafePublisher(publisher);
  if (!who) return text;
  if (new RegExp(`source:\\s*${who.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i").test(text)) return text;
  return `${text}\n\nSource: ${who}`;
}

export function stripOwnLink(text) {
  return String(text || "")
    .replace(/https?:\/\/(?:www\.)?scoopfeeds\.com\/\S*/gi, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * SPLIT, DON'T CUT.
 *
 * The first version fitted every post to 280 characters and dropped whatever
 * did not finish inside it. DrJ: "can we not add follow-up posts where the
 * principal post is longer and truncating it would not yield the actual or
 * meaningful sense." Correct. X threads natively, a chain outperforms a
 * truncated single, and losing the back half of a story to a character limit is
 * a self-inflicted wound.
 *
 * Packs whole SENTENCES into parts. A sentence is never broken across two posts
 * unless it alone exceeds the limit, in which case it wraps at a word boundary
 * — mid-word is never acceptable, and mid-sentence only when the alternative is
 * nothing at all.
 *
 * Each part costs $0.015 and counts against X_TEXT_MAX_PER_DAY, so a long story
 * spends more of the day's budget than a short one. That is the right trade —
 * it is the same story either way — and it is why the caller still refuses to
 * BEGIN a chain that does not fit the budget that remains.
 */
export function splitForThread(text, limit = 280) {
  const body = String(text || "").trim();
  if (!body) return [];
  const g = (s) => [...new Intl.Segmenter("en", { granularity: "grapheme" }).segment(s)].length;
  if (g(body) <= limit) return [body];

  const pieces = body.match(/[^.!?\n]+(?:[.!?]+["')\]]?|\n+|$)/g) || [body];
  const parts = [];
  let cur = "";
  const flush = () => { if (cur.trim()) parts.push(cur.trim()); cur = ""; };

  for (let piece of pieces) {
    piece = piece.replace(/\s+$/, " ");
    if (g(piece.trim()) > limit) {
      // One sentence longer than an entire post. Wrap at word boundaries.
      flush();
      let line = "";
      for (const w of piece.trim().split(/\s+/)) {
        if (line && g(line + " " + w) > limit) { parts.push(line); line = w; }
        else line = line ? line + " " + w : w;
      }
      if (line) cur = line + " ";
      continue;
    }
    if (cur && g((cur + piece).trim()) > limit) flush();
    cur += piece;
  }
  flush();
  return parts;
}

/**
 * Numbering, but only where it earns its characters.
 *
 * Two posts read as a thread without being told. Three or more benefit from
 * knowing where they are and that there IS an end. The composer's own "(1/3)"
 * markers are stripped first, because our re-split changes the count and a
 * wrong marker is worse than none.
 */
export function numberThread(parts) {
  if (parts.length < 3) return parts;
  return parts.map((p, i) => `${p} (${i + 1}/${parts.length})`);
}

/** The composer's part markers, which our re-split invalidates. */
export function stripPartMarkers(text) {
  return String(text || "").replace(/\s*\(\d+\/\d+\)\s*$/g, "").trim();
}

/** Thread parts grouped and ordered; singles as groups of one. */
export function groupPosts(rows) {
  const groups = new Map();
  for (const r of rows) {
    const key = r.thread_group_id || `single:${r.id}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  for (const parts of groups.values()) {
    parts.sort((a, b) => (a.thread_position ?? 0) - (b.thread_position ?? 0) || a.id - b.id);
  }
  return [...groups.values()];
}

/** A thread must be whole. A half-posted thread reads worse than none. */
export function isComplete(parts) {
  const total = parts[0]?.thread_total;
  if (!total || total <= 1) return parts.length === 1;
  if (parts.length !== total) return false;
  return parts.every((p, i) => (p.thread_position ?? i + 1) === i + 1);
}

/**
 * The picture that rides the opening post.
 *
 * Deliberately the SAME call the Bluesky path makes — `ensureCard(article,
 * "og")` — so a story looks identical on both networks and the disk cache is
 * shared rather than doubled. The card already carries the headline, the
 * category, the photo and "Via <source>", which is why it also answers the
 * attribution complaint on its own.
 *
 * NEVER throws. A missing font, a pruned article or a render failure costs the
 * post its picture, not its existence.
 */
export async function cardBytesFor(articleId, { _article = getArticleById, _card = ensureCard, _ready = isCardRendererReady } = {}) {
  try {
    if (!_ready()) { logger.warn("𝕏 text: card renderer not ready — posting without a picture"); return null; }
    const article = _article(articleId);
    if (!article?.title) return null;
    const card = await _card(article, "og");
    return card?.buffer?.length ? card.buffer : null;
  } catch (err) {
    logger.warn(`𝕏 text: no card for ${articleId} — ${err.message.slice(0, 140)}`);
    return null;
  }
}

export async function runXTextCycle({ now = Date.now(), deps = {} } = {}) {
  const {
    _postToX = postToX,
    _list = listFreshPendingXPosts,
    _mark = markXPostsPosted,
    _count = countXTextPostsSince,
    _entities = getArticleEntitiesForTagging,
    _cardBytes = cardBytesFor,
  } = deps;

  if (autopostBlocked("x")) {
    // DrJ, 1 Dec 2026: automated X posts are stopped whatever the flags say.
    return { status: "stopped" };
  }
  if (!xTextEnabled()) {
    // The cron still fires at :10 and :40. Say why, but only when the old
    // switch is on — that is the host that was posting, and a silent return
    // would look exactly like the job never ran.
    if (process.env.X_TEXT_POST_ENABLED === "1") {
      logger.info("𝕏 text: headline cards off — X_HEADLINE_CARDS_ENABLED is not 1 or true " +
        "(X_TEXT_POST_ENABLED=1 no longer posts)");
    }
    return { status: "off" };
  }
  if (!isXConfigured()) {
    logger.warn("𝕏 text: headline cards are enabled but the client is not configured — nothing posted");
    return { status: "not-configured" };
  }

  const max = MAX_PER_DAY();
  const already = _count(now - 24 * 3600_000);
  if (already >= max) {
    logger.info(`𝕏 text: cap ${already}/${max} in the last 24h — nothing posted`);
    return { status: "capped", already, max };
  }

  const sinceMs = now - MAX_AGE_HOURS() * 3600_000;
  const rows = _list({ sinceMs, articleLimit: ARTICLES_PER_CYCLE() });
  if (!rows.length) {
    logger.info(`𝕏 text: nothing fresh in the last ${MAX_AGE_HOURS()}h`);
    return { status: "idle", posted: 0 };
  }

  let posted = 0;
  const results = [];
  for (const parts of groupPosts(rows)) {
    if (already + posted >= max) {
      // NO SILENT CAP. Say what was left rather than implying the queue was empty.
      logger.info(`𝕏 text: budget reached at ${already + posted}/${max} — ${rows.length - posted} item(s) left for the next cycle`);
      break;
    }
    if (!isComplete(parts)) {
      logger.info(`𝕏 text: skipping an incomplete thread (${parts.length}/${parts[0]?.thread_total ?? "?"} parts present)`);
      continue;
    }
    // A whole thread must fit the remaining budget, or it is not started.
    if (already + posted + parts.length > max) {
      logger.info(`𝕏 text: a ${parts.length}-part thread does not fit the remaining budget — left for the next cycle`);
      continue;
    }

    const tags = hashtagsFor({
      title: parts[0].article_title || "",
      entities: _entities(parts[0].article_id),
    });
    const publisher = parts[0].source_name || null;

    // PLAN THE WHOLE CHAIN BEFORE POSTING ANY OF IT.
    //
    // Splitting can turn one queue row into several posts, so the post count is
    // not known until the text is built. Planning first means the budget check
    // sees the REAL number and a chain is never started that cannot finish —
    // a half-posted thread is the one outcome worse than a delayed one.
    const planned = [];
    for (let i = 0; i < parts.length; i++) {
      // RECOMPOSED, not merely stripped. These were written for a human to
      // paste, where the link carried the attribution AND the "read the rest".
      // Order matters: drop the link, then the composer's generic tag block,
      // then its part markers (our re-split invalidates them), then any
      // sentence cut for a link that no longer exists.
      let body = completeSentencesOnly(
        stripPartMarkers(stripComposerTags(stripOwnLink(parts[i].post_text))));
      if (!body) {
        // The composer itself stored a fragment — threading cannot recover text
        // it never kept. Drop this part; the thread ends earlier and still
        // reads. If it is the OPENING part there is no post to make at all.
        logger.info(`𝕏 text: dropping part ${i + 1}/${parts.length} — the composer stored nothing complete`);
        if (i === 0) { planned.length = 0; break; }
        continue;
      }
      // Source on the very first post only: repeated down a chain it is noise.
      if (planned.length === 0) body = addSource(body, publisher);
      // Reserve room on the opener for the tags appended after the split.
      for (const chunk of splitForThread(body, planned.length === 0 ? 280 - 40 : 280)) {
        planned.push({ text: chunk, id: parts[i].id });
      }
    }
    if (!planned.length) continue;

    // Tags ride the opener, after splitting, so they cannot push a chunk over.
    planned[0].text = withHashtags(planned[0].text, tags);
    const numbered = numberThread(planned.map(x => x.text));
    numbered.forEach((t, i) => { planned[i].text = t; });

    if (already + posted + planned.length > max) {
      logger.info(`𝕏 text: a ${planned.length}-post chain does not fit the remaining budget ` +
        `(${already + posted}/${max}) — left for the next cycle`);
      continue;
    }

    // Rendered once per chain, BEFORE the first post, and attached only to the
    // opener: replies in a thread inherit the opener's card in the timeline, so
    // repeating it down the chain buys nothing and costs an upload each time.
    const imageBytes = await _cardBytes(parts[0].article_id);

    let replyToId = null;
    const doneIds = [];
    try {
      for (const step of planned) {
        const res = await _postToX({
          text: step.text,
          replyToId,
          imageBytes: replyToId === null ? imageBytes : null,
        });
        replyToId = res.id;
        if (!doneIds.includes(step.id)) doneIds.push(step.id);
        posted += 1;
      }
      _mark(doneIds, now);
      results.push({ ids: doneIds, url: `https://x.com/i/status/${replyToId}`, posts: planned.length });
      logger.info(`𝕏 TEXT POSTED ${planned.length === 1 ? "single" : planned.length + "-post thread"}` +
        `${imageBytes ? " +card" : " (no card)"}` +
        `${tags.length ? ` tags=${tags.join(" ")}` : ""} (${already + posted}/${max} today)`);
    } catch (err) {
      // Whatever went out stays marked, so a retry cannot repeat it. The rest of
      // the thread is left pending rather than forced.
      //
      // The mark is itself wrapped: it threw once (a status the CHECK
      // constraint rejected), and because THIS call is the recovery path, its
      // throw escaped the loop and killed the whole cycle after one post. A
      // recovery path that can fail the same way as the thing it recovers from
      // is not a recovery path.
      try { if (doneIds.length) _mark(doneIds, now); }
      catch (markErr) {
        logger.error(`𝕏 text: posted ${doneIds.length} part(s) and could NOT record it — ` +
          `they may be reposted. ${markErr.message.slice(0, 160)}`);
      }
      logger.error(`𝕏 text post failed after ${doneIds.length}/${parts.length} part(s): ${err.message.slice(0, 200)}`);
    }
  }

  return { status: "ok", posted, cap: max, results };
}
