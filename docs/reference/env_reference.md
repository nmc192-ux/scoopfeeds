# Environment / feature-flag reference

**Status:** current as of 2026-07-20 (commit `6046e11`). This is the single list — it did
not exist before; `backend/.env.example` documented 77 of the ~262 vars the code reads.

**How to read this**

- **Default** = what the *code* falls back to when the var is unset. Most prod behaviour
  runs on these — prod's `.env` sets only ~57 keys.
- **Prod** = whether the value is explicitly set on the server (`/opt/scoopfeeds/backend/.env`).
  "default" means the code default is in force.
- **Runtime-flip** = safe to change and restart the affected container without a migration
  or rebuild. `build` = frontend build-time (requires a rebuild). `migration` = needs one.
- Booleans are parsed as the literal string `"true"` unless noted; anything else is false.

> ⚠️ **One live config hazard remains** (not changed — DrJ's call):
> - `STORYLINE_ENABLED` appears **twice** in prod `.env` (lines 53 and 59, both `true`).
>   dotenv takes the last one, so editing the first has no effect. Harmless today, a trap later.
>
> **Resolved 2026-07-20 (commit fixing the cat-span divergence):** `EVENT_ENTITY_MAX_CATSPAN`
> used to be read in three places with three defaults — `3` (storyAffinity, the live matcher),
> `5` (eventBreaker's legacy ctx), `999` (eventPromoter's signature path). The breaker's
> legacy path was deleted (with the retired `EVENT_UNIFIED_AFFINITY` flag), and the signature
> path now reads its own `EVENT_SIGNATURE_MAX_CATSPAN`. So `EVENT_ENTITY_MAX_CATSPAN` now has a
> single reader (storyAffinity) and one meaning.

---

## Event graph — matcher / promoter

| Var | Default | Prod | Runtime-flip | Purpose |
|---|---|---|---|---|
| `EVENT_UNIFIED_AFFINITY` | `false` | **`true`** | yes | Wave 2. One `storyAffinity` measure shared by promoter/merge/breaker. Killed the create-merge-split treadmill. |
| `EVENT_MIN_ARTICLES` | `5` | default | yes | Cluster size (or ≥1 bound market) required to promote an event. |
| `PROMOTER_YIELD_MS` | `50` | default | yes | Ceiling on how long the promoter may hold the worker's JS thread between yields. `0` disables yielding and restores the pre-2026-08-31 monopolising behaviour — the only value for which a promote cycle can again starve RSS timeouts and BullMQ lock renewal. Garbage or negative falls back to `50` rather than to `0`. |
| `WORKER_QUEUES` | unset = every queue | `ingestion,video,video_render,longform,social,enrichment,radio,newsletter` on `worker`; `analysis,reality-index` on `worker-graph` | no (restart) | Which queues a worker container consumes. The two lists must PARTITION the queue set — a queue in both runs its cycle twice (the `isRunning` guards are process-local), a queue in neither goes silently dark. `workerQueues.test.js` reads the compose file and fails on either. An unknown name refuses the boot. |
| `EVENT_MATCH_TAU` | `0.78` | default | yes | Cluster↔event centroid-cosine floor for a match. |
| `EVENT_MERGE_TAU` | `0.86` | default | yes | Event↔event cosine floor confirming a convergence merge. |
| `EVENT_MATCH_COSINE_FLOOR` | = `MATCH_TAU` | default | yes | Override the match cosine floor independently. |
| `EVENT_MERGE_COSINE_FLOOR` | = `MERGE_TAU` | default | yes | Override the merge cosine floor independently. |
| `EVENT_ENTITY_MIN` | `0` (off) | **`0.05`** | yes | Legacy rarity-weighted entity gate. `0` disables. Superseded by unified affinity but still gates signature writes. |
| `EVENT_ENTITY_TOPK` | `40` | default | yes | Top-K rarest entity keys kept per entity set. |
| `EVENT_ENTITY_CORE_FRAC` | `0.3` | default | yes | Key must appear in ≥ this fraction of members to count as "core". |
| `EVENT_ENTITY_MAX_CATSPAN` | `3` | default | yes | Hub filter for the live matcher (storyAffinity): drop entities spanning more than N categories. Single reader as of 2026-07-20. |
| `EVENT_SIGNATURE_MAX_CATSPAN` | `999` (no filter) | default | yes | Hub filter for the DURABLE signature path only (upsertSignature → chainStoryline). Separate from the matcher on purpose — see the open question in the architecture doc. |
| `EVENT_PROMOTE_MAX_CLUSTER_AGE_MS` | `48h` | default | yes | Only clusters refreshed within this window may spawn NEW events. |
| `EVENT_CLOSE_ENABLED` | `false` | **`true`** | yes | R2a temporal bounds: dormant events eventually close and can never re-absorb. |
| `EVENT_CLOSE_AFTER_MS` | `21d` | default | yes | Inactivity before a dormant event closes. |

### Affinity thresholds (`storyAffinity.js`)

| Var | Default | Prod | Runtime-flip | Purpose |
|---|---|---|---|---|
| `AFFINITY_T_MATCH` | `0.23` | default | yes | ent ≥ this ⇒ AFFINE (attach/merge allowed). |
| `AFFINITY_T_DISJOINT` | `0.19` | default | yes | ent < this ⇒ FOREIGN (breaker may split). Between the two ⇒ AMBIGUOUS, everything holds. |
| `AFFINITY_MIN_CORE_KEYS` | `2` | default | yes | Coherence contract: fewer core keys ⇒ incoherent. |
| `AFFINITY_MIN_CORE_IDF` | `4` | default | yes | Coherence contract: core idf mass floor. |
| `AFFINITY_NEWBORN_MAX_MEMBERS` | `8` | default | yes | Newborn exemption from the incoherence check (R1). |
| `AFFINITY_NEWBORN_MAX_AGE_MS` | `24h` | default | yes | Newborn exemption by age. |

### Coherence gate and slug-follow (#179, `eventCoherence.js`, `eventPromoter.js`)

| Var | Default | Prod | Runtime-flip | Purpose |
|---|---|---|---|---|
| `EVENT_COHERENCE_GATE` | `false` | unset (off) | yes (read per cycle) | Hold incoming articles that are FOREIGN to an event's core when they would pull its coherence below the floor. Calibrate the floor with `scripts/coherence-report.mjs` before turning on. |
| `EVENT_COHERENCE_FLOOR` | `0.6` | unset (default) | yes | Coherence floor for the gate and for `coherence.level: "low"` in the dossier API. `0.6` is the audit's suggestion, not yet measured on prod. |
| `EVENT_COHERENCE_API` | `true` | unset (on) | yes | Kill switch for the `coherence` block on `GET /api/ri/events/:slug`. |
| `EVENT_READER_ELIGIBILITY` | `true` | unset (on) | yes (read per request) | #243. Hides events from every reader list (`/api/ri/events`, world map, `/api/v1/events`, sitemap, social carousel and caption/reel event lookups, newsletter) when they have < 3 named outlets, one outlet supplies > 70% of their articles, or their #179 coherence score is below `EVENT_COHERENCE_FLOOR` (sitemap and the article→event lookups apply the outlet rules only). Hides only; no row is changed. `false` restores the old lists. Report: `scripts/reader-eligibility-report.mjs`. |
| `PROMOTER_SINGLE_SOURCE_GUARD` | `true` | unset (on) | yes (read per cycle) | #243. The promoter refuses to create an event from one outlet, or to grow (match / absorb / adopt) an event whose members plus incoming articles are still one outlet. Each refusal is a `🧭 promoter-refuse-single-source` line; merges are not guarded. `false` restores the old behaviour. |
| `EVENT_SLUG_FOLLOWS_HEADLINE` | `false` | unset (off) | yes | Mint a new slug when an adopted lead headline shares under half its words with the slug; the old slug 301s (table `event_slug_aliases`). |

### W2.1 merge floor — **shipped DISABLED, do not enable without recalibration**

| Var | Default | Prod | Runtime-flip | Purpose |
|---|---|---|---|---|
| `EVENT_MERGE_FLOOR_MIN_SIDE` | `0` (**disabled**) | default | yes | Block an AFFINE merge when the smaller side has fewer than N articles. `0` = no-op. |
| `EVENT_MERGE_FLOOR_ENT` | `0.50` | default | yes | The ent below which the thin-side block applies. |

**Why it is off:** calibration on the 2026-07-16 COW showed labeled SAME pairs span
containment **0.248–0.377 — entirely below the 0.50 floor**, so the `ent < 0.50` condition is
always-true for real merges and the floor collapses to "block every thin-sided merge",
including the R1 newborn continuation (0.248 / min-side 5). That would re-open under-merge
churn through the anti-blob door. Recalibrate on the decision-time `(ent, min-side)` corpus
the 🧭 `promoter-merge` line now logs, then set a threshold from real distributions — or
conclude no floor is the honest answer.

## Event breaker + A5 facets

| Var | Default | Prod | Runtime-flip | Purpose |
|---|---|---|---|---|
| `EVENT_BREAKER_ENABLED` | `false` | **`true`** | yes | Curative splitter: spins genuinely foreign sub-clusters out of an event. |
| `EVENT_BREAKER_MIN_ARTICLES` | `6` | default | yes | Minimum members before an event is a breaker candidate. |
| `EVENT_BREAKER_DISJOINT` | `0.06` | default | yes | Legacy (non-unified) core-overlap split threshold. |
| `EVENT_BREAKER_DETACH` | `false` | **`true`** | yes | Trim un-clusterable orphan tails from kept events. |
| `EVENT_BREAKER_MAX_PASSES` | `6` | default | yes | Sweep convergence bound. |
| `EVENT_FACETS_PERSIST` | `false` | **`true`** | yes | A5: persist render-ready facets (`event_facets`). Requires unified affinity. |
| `EVENT_FACET_TAU` | `0.88` | default | yes | **Presentation-only** sub-clustering tau for facets. Does NOT affect the breaker's split decision (still 0.78). |
| `FACET_MIN_ARTICLES` | `5` | default | yes | Earn-render: minimum articles for a facet to qualify. |
| `FACET_MAX_SHARE` | `0.5` | default | yes | A facet holding more than this share of the event is a pseudo-event, not an angle — rejected. |
| `FACET_DEDUP_OVMIN` | `0.5` | default | yes | Member **overlap-over-min** (containment) dedup threshold. Chosen empirically over Jaccard: tombstone duplicates are *nested* accretion stages, where Jaccard misses (0.22–0.25) and overlap-over-min catches (0.5–1.0). |

## Storylines (R2b)

| Var | Default | Prod | Runtime-flip | Purpose |
|---|---|---|---|---|
| `STORYLINE_ENABLED` | `false` | **`true`** ⚠️dup | yes | Chain a new event to a prior episode's storyline. Feeds the dossier ANGLES section. |
| `STORYLINE_MIN` | `0.25` | default | yes | Weighted-Jaccard floor for chaining. |
| `STORYLINE_MIN_SHARED_IDF` | `10` | default | yes | Rare-evidence floor: ≥2 shared keys carrying this idf mass. Prevents the subset-degeneracy failure (a police seizure chained to a singer obituary). |
| `STORYLINE_LOOKBACK_MS` | `90d` | default | yes | How far back to search for a prior episode. |

## Dossier timeline (A6)

| Var | Default | Prod | Runtime-flip | Purpose |
|---|---|---|---|---|
| `EVENT_TL_DEDUP_TAU` | `0.88` | default | yes | Near-dup cosine for grouping articles into one occurrence. |
| `EVENT_TL_DEDUP_WINDOW_H` | `6` | default | yes | **Load-bearing.** Caps an occurrence's time span. Without it, near-dup clustering chains distinct beats across days (78 articles / 100h into one row). At 12h two same-day strike rounds wrongly merged; 6h separates them. |
| `EVENT_TL_MIN_DEDUP` | `4` | default | yes | Below this article count, dedup is a no-op so thin events never over-collapse. |
| `EVENT_TIMELINE_MAX_EVENTS` | `2000` | default | yes | Selection window for the `event_timeline` writer (was a hardcoded 500). See the starvation failure mode in the architecture doc. |

## LLM — Claude is the only generation provider (cost rails from gate (a))

All generation goes through `realityIndex/llmQueue.js` to Anthropic's Messages API
(`@anthropic-ai/sdk`). Transient errors (503/429/529, resets) retry with backoff. **Hard
errors** (401/402/403, "credit balance is too low", model 404) are not retried: one loud
`logger.error`, a Healthchecks `/fail` ping, and a circuit breaker that stops calling for
~15 min, then probes once. There is **no fallback provider** — callers fall back to their
own deterministic paths. Every attempt writes an `llm_usage` row (migration 040).

| Var | Default | Prod | Runtime-flip | Purpose |
|---|---|---|---|---|
| `ANTHROPIC_API_KEY` | — | **set before deploy** | yes | The credential. Unset = every LLM caller takes its deterministic path (and `VIDEO_SPEC_ENABLED` aborts the video cycle). |
| `ANTHROPIC_MODEL` | `claude-haiku-5-5` | default | yes | Default model for every task (and video packaging). A model absent from `llmPricing.js` still works; its `llm_usage.est_cost_usd` is NULL and it warns once. |
| `ANTHROPIC_RPM` | `50` | default | yes | Requests/minute window for the serial queue. |
| `VIDEO_SPEC_MODEL` | `claude-haiku-5-5` | default | yes | Model for the video **spec** call only (the hard one). Candidate: `claude-sonnet-5-5` — measure with `scripts/llm-ab.mjs`. |
| `VIDEO_VISION_MODEL` | `claude-haiku-5-5` | default | yes | Model for shot-resolver vision checks (frames sent as image blocks; fails closed). |
| `LLM_HEALTH_PING_URL` | unset | **set (Healthchecks check: period 1h, grace 1h)** | yes | Optional. A plain success ping after a successful Claude call, at most once per 10 min per process (so the check alerts if no call succeeds anywhere for ~2h); `/fail` with a redacted reason on a hard LLM error (red immediately); the first success after a failure pings at once. The URL is a bearer token — never logged. Same helper and rules as the other heartbeats. |
| `LLM_HEALTH_PING_INTERVAL_MS` | `600000` | default | no | Minimum gap between success pings, per process (shared by the LLM and embed checks). Test seam; leave unset. |
| `LLM_BREAKER_THRESHOLD` | `3` | default | no | Consecutive hard failures that open the breaker. |
| `LLM_BREAKER_COOLDOWN_MS` | `900000` | default | no | How long an open breaker returns null without calling the API (15 min), then one probe. One warn line on open / re-open / close. State is per process (web / worker / scheduler each keep their own). |
| `LLM_DAILY_CALL_CAP` | `2000` | default | yes | Hard daily ceiling on LLM calls (consumed once per call, not per retry). Includes `ig-summary`, `script-writer`, `video-spec`, `video-vision`. |
| `LLM_DISABLED` | unset | default | yes | Kill switch; deterministic fallbacks take over. |
| `LLM_RETRY_DELAYS_MS` | `4000,9000,18000` | default | no | Transient-error backoff. Test seam; leave unset. |
| `ANALYSIS_MAX_OUTPUT_TOKENS` | `1024` | default | yes | Output cap (cost rail) for analysis briefs / deep dives. |
| `LIVE_EVENTS_MAX_OUTPUT_TOKENS` | `1536` | default | yes | Output cap for the live-event dossier synthesis. |

**Thinking is OFF on every Claude call by default** (`thinking: {type:"disabled"}`). `claude-haiku-5-5`
emits a thinking block unless told not to, and thinking tokens count against `max_tokens`: on
2026-10-09 the first production `live-events` call (cap 1536) returned no text at all. A call can opt in
with the `thinking` option (`true` = model default; an object is sent verbatim). If a model ever rejects
`disabled` with a 400, `llmQueue` drops it for the rest of the process and warns loudly. An empty answer
at `stop_reason=max_tokens` is logged as `EMPTY TEXT at stop_reason=max_tokens for task "<name>"` and
recorded as `llm_usage.error_class = empty_max_tokens` — watch for it.

Task names in `llm_usage` / `/scoop-ops/metrics-ops` (`metrics.llm_usage`): `actors`,
`analyst-brief`, `event-carousel`, `market-match`, `outcome-resolve`, `synth-question`,
`radio-gate`, `radio-headline`, `radio-judge`, `longform-*`, `live-events`,
`analysis-brief|persp|explained`, `deep-dive`, `ig-summary`, `script-writer`,
`video-spec`, `video-packaging`, `video-vision`, and `embed` (the embedding lane).

### Embeddings — Gemini (embeddings ONLY; generation is Claude)

`llmQueue.embed()` calls the Gemini Embedding API (`gemini-embedding-001`, 768-dim via
`outputDimensionality`). Gemini has no generation path anywhere in the code. Each embed is one
`llm_usage` row (task `embed`; `embedContent` returns no token usage and the price table has no
embedding rate, so tokens and `est_cost_usd` are NULL — calls and failures are still counted).
A **hard error** (billing / auth / permission / dead model) logs one loud line (rate-limited) and
pings `/fail` on `EMBED_HEALTH_PING_URL`; a success ping goes out at most once per 10 min per
process; the first success after a failure pings at once.

| Var | Default | Prod | Runtime-flip | Purpose |
|---|---|---|---|---|
| `GEMINI_API_KEY` | — | set | yes | Credential (embeddings only). |
| `GEMINI_EMBEDDING_MODEL` | `gemini-embedding-001` | default | no | The pinned embedding model. Recorded per vector in `embedding_meta.model`; changing it means a re-embed (`scripts/reembed.mjs --clear --yes --run`). |
| `EMBED_PROVIDER` | `gemini` | default | no | `gemini` \| `cloudflare` (bge-base, 768-dim) \| `ollama` (nomic-embed-text, 768-dim). The last two are dormant code — nothing deploys Ollama. |
| `LLM_EMBED_DIMS` / `GEMINI_EMBED_DIMS` | `768` | default | no | Must match the `vec0` table (`FLOAT[768]`). |
| `LLM_EMBED_CONCURRENCY` | `4` | default | no | Concurrent embed calls. |
| `EMBED_HEALTH_PING_URL` | unset | **set (Healthchecks check: period 1h, grace 1h)** | yes | Optional. `/fail` with a redacted reason on a hard embed error; a plain success ping after a successful embed (≤ once per 10 min per process, `LLM_HEALTH_PING_INTERVAL_MS`). The URL is a bearer token — never logged. Independent of `LLM_HEALTH_PING_URL`. |
| `OLLAMA_BASE_URL` / `OLLAMA_EMBED_MODEL` / `OLLAMA_EMBED_PREFIX` | `http://localhost:11434` / `nomic-embed-text` / `1` | unset | no | Only if `EMBED_PROVIDER=ollama` (dormant). |
| `CLOUDFLARE_ACCOUNT_ID` / `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_EMBED_MODEL` | — | unset | no | Only if `EMBED_PROVIDER=cloudflare` (dormant). |

**One model per index.** Vectors from different models must never mix: `searchNearest({ model })`
filters by `embedding_meta.model` and `embeddings_by_model` on `/scoop-ops/ri-ops/dashboard` shows
whether the index is mixed. `scripts/reembed.mjs` needs no cutover today — embeddings stay on
`gemini-embedding-001`; it is a tool for a future model change and a gap-filler.

### Removed in this change (setting any of these now does nothing)

`GEMINI_GENERATION_MODEL`, `GEMINI_DISABLED`, `GEMINI_RPM`, `LLM_PROVIDER`, `LLM_PREMIUM_PROVIDER`,
`LLM_RPM`, `CEREBRAS_*`, `GROQ_*`, `DEEPSEEK_*`, `NVIDIA_API_KEY`, `NIM_*`, `CLOUDFLARE_GEN_MODEL`,
`OLLAMA_MODEL` (generation).

**Removed 2026-10-22 (DrJ: paid Google usage is embeddings only):** `GOOGLE_TRANSLATE_KEY` (Google Cloud Translation tier in `translator.js`) and `GOOGLE_TTS_KEY` (Google Cloud TTS tier in `ttsService.js`). Setting either now does nothing. The free, keyless Google Translate voice in `ttsService.js` stays; it has no bill. `GOOGLE_VISION_API_KEY` is untouched: unset in prod, so it costs nothing.

| `ENTITY_EXTRACTION_ENABLED` | `false` | **set** | yes | LLM/NER entity extraction feeding the affinity measure. |
| `ENTITY_EXTRACTION_BATCH` | `100` | **set** | yes | Articles per extraction batch. |
| `ENTITY_IDF_ENABLED` | `false` | default | yes | Maintain the rolling entity-IDF window that all rarity weighting depends on. |
| `ENTITY_IDF_WINDOW_MS` | `30d` | default | yes | IDF rolling window. |
| `ACTOR_EXTRACT_PER_CYCLE` | `25` | default | yes | Events per actor-extraction cycle (ledgered; see migration 016). |
| `WHAT_WE_KNOW_ENABLED` | unset (**off**) | unset | yes (read per cycle) | #250. Hourly (`:31`) generator for the dossier's AI-written "What we know" block. On only when literally `"1"`. Coherence `"ok"` events only, never sensitive headlines, ≥3 outlets; ledgered like the actor extractor (migration 043). Do not switch on before `EVENT_COHERENCE_GATE` is on in prod. |
| `WHAT_WE_KNOW_PER_CYCLE` | `10` | unset | yes | LLM calls per `whatWeKnow` cycle (skips do not count). Worst case 10 × 24 = 240 calls/day against `LLM_DAILY_CALL_CAP`; ≈ $0.11/day at Haiku prices. Lowered from the spec's 20 because current monthly spend could not be measured at build time. |
| `WHAT_WE_KNOW_API` | `true` | unset (on) | yes (read per request) | Kill switch for `what_we_know` on `GET /api/ri/events/:slug`. Served only with a stored `ok` block AND a live coherence level of `"ok"`; nothing is served while no rows exist. |
| `MORNING_SCOOP_V2` | unset (**off**) | unset | yes (read per send) | #263. Morning Scoop built from the day's dossiers: top 6 reader-eligible events (shared prominence, `eventsDao.topEventsByProminence`), a "Your topics" block for subscribers with topics, new look, Intern sign-off. On only when literally `"1"`. Mechanical text only, no AI copy. Fewer than 3 eligible events → that day falls back to the article list (logged). Off: the email is byte-identical to before (`morningScoop.v1.golden.json`). Preview either version at `/scoop-ops/newsletter/preview?v2=1` (`&edition=americas`, `&topics=tech,world`). Same subscribers, same two send times. |
| `SMTP_HOST` | unset (mail skipped) | unverified (set on the server) | restart | Morning Scoop and all newsletter mail (`services/mailer.js`). Without host, user and pass every send is skipped and logged. |
| `SMTP_PORT` | `587` | unverified | restart | `465` switches to implicit TLS. |
| `SMTP_USER` / `SMTP_PASS` | unset | unverified (secret) | restart | SMTP credentials. Never commit. |
| `NEWSLETTER_FROM` | `Scoop <no-reply@scoopfeeds.com>` | unverified | yes (read per send) | From address for newsletter mail. |
| `NEWSLETTER_SPONSOR_NAME` / `_TAGLINE` / `_URL` / `_CTA` | unset (no sponsor block) | unverified | yes (read per send) | Optional "Presented by" block in the Morning Scoop (both versions). Shown only when NAME and URL are set; CTA defaults to `Learn more →`. |
| `COVERAGE_GAPS_ENABLED` | unset (**on**, flipped after 24 h dark) | unset | yes (read per run) | #262. Weekly Gap Report cron (Monday 05:17 UTC, in-process). On unless set to something other than `"1"` (`0` switches it off). Inserts one `coverage_gap_reports` row per week (migration 044) and never rewrites an existing week. The daily `/api/ri/gaps/daily` list is computed on request and does not need this flag. Measured by region only. |
| `ORIGINALS_QUIZ_ENABLED` | unset (**on**, flipped after 24 h dark) | unset | yes (read per run) | #271. Weekly quiz "Did you scoop it?" cron (Monday 06:17 UTC, in-process). On unless set to something other than `"1"` (`0` switches it off). One Claude call per week (task `weekly-quiz`); writes one `weekly_quizzes` row per week (migration 045), `published` or `refused`, never rewritten. The page `/originals/quiz` stays behind the v2 gate. |
| `BY_THE_NUMBERS_ENABLED` | unset (**off**) | unset | yes (read per run) | #272. "By the numbers" daily picker (05:58 UTC, in-process). On only when literally `"1"`. **No AI call**: picks one number from `event_what_we_know` facts of the last 36 h (status `ok`), re-checked verbatim in ≥ 2 outlets' current reports, never a casualty count; writes one `daily_numbers` row per UTC day (migration 046), never rewritten. Has nothing to pick until `WHAT_WE_KNOW_ENABLED` produces rows. The shelf is on `/originals` (v2 gate); the 1080×1350 image is admin-only at `/scoop-ops/originals/numbers/:day.png` (Bearer token), for posting by hand. |
| `GAP_MIN_PRESENT` | `4` | unset | yes (read per call) | #262. Distinct outlets from one region an event needs in the window to count as "big" there. |
| `GAP_MIN_BASE` | `5` | unset | yes (read per call) | #262. A region needs at least this many outlets publishing anything in the window before its silence on a story counts as a gap. |
| `GAP_DAILY_MAX` | `10` | unset | yes (read per call) | #262. Gaps kept in the daily list (the weekly report keeps 20). |

## Frontend (build-time — `VITE_*` requires a rebuild)

| Var | Default | Prod | Runtime-flip | Purpose |
|---|---|---|---|---|
| `VITE_SENTIMENT_ENABLED` | `false` (**hidden**) | default | **build** | Sentiment module. Hidden because it fails comprehensibility, not data sufficiency — see the architecture doc. |
| `VITE_WHAT_WE_KNOW` | `false` (**dark**) | unset | **build** | #250 "What we know" dossier block. Dark: `?wwk=1` shows it per visit. Renders only when the API sends `what_we_know`. |
| `VITE_RADIO_MINIPLAYER` | `false` (**dark**) | unset | **build** | #261 persistent ScoopFeeds Radio mini-player in the v2 chrome (`components/radio/RadioMiniPlayer.jsx`). Dark: `?radio=1` shows it per visit (kept in sessionStorage; `?radio=0` clears it). Either way it renders only when `/api/radio/now.json` returns a `watchUrl` (i.e. `RADIO_PUBLIC_WATCH_URL` is set). The YouTube embed loads only after the reader clicks Listen; never autoplays. |
| `VITE_COVERAGE_GAPS` | `false` (**dark**) | unset | **build** | #262 `/gaps` Coverage Gaps page. Dark: `?gaps=1` shows it per visit; otherwise `/gaps` is a 404. |

## Site flags (runtime — served to the SPA by `GET /api/site-config`)

| Var | Default | Prod | Runtime-flip | Purpose |
|---|---|---|---|---|
| `SITE_MARKET_ODDS` | off (anything but literally `"true"`) | unset (**off**) | yes (restart; the SPA caches the answer 5 min) | Reality Index, Truth Gap, anomaly chips and market-implied probabilities on every reader surface (homepage cards, topic and feed cards, dossier, reader modal). Off also hides the `/predictions`, `/truth-gap`, `/anomalies` pages (they redirect home) and stops the badge fetch. Since #205 it also governs outward text: the newsletter's Reality Index block and the Instagram-feed / Bluesky caption callout ("📊 Markets price this at N% … Polymarket") are not built while it is off. One definition: `backend/src/config/marketOdds.js`. The SPA treats a failed or slow `/api/site-config` as off. **Turning it on is stop-list item 6 — DrJ only.** |
| `SITE_V2` | off (anything but literally `"true"`) | unset (**off**) | yes (restart) | Reader-facing v2 pass: `LoadingCard` skeletons on the homepage, the "Reading N newspapers…" loading line (N from `/api/news/stats` `scheduler.sourceCount`; omitted if unknown), the 404 and empty-search copy, and (issue #173) the five-door chrome: new header with topic chips, phone bottom bar and footer (English only, no language switch), plus redirects of the old addresses (`/health /climate /sports /ai /space` → `/topic/*`, `/finance /macro /predictions /truth-gap /world-map` → `/markets?tab=*`, `/analysis` → `/briefs`, `/dashboard` → `/saved`, `/timeline/:slug` → `/events/:slug#timeline`, `/sources` → `/about#sources`, `/live` → `/live-tv`). Since #188 it also applies the shared design tokens as the page base on every page (`html.sf-v2`: paper/ink, Schibsted Grotesk for UI, Newsreader for reading text, Anton as the display face; tokens in `frontend/src/styles/tokens.css`). Also switchable per visit with `?v2=1` (`?v2=0` clears). |
| `SEO_SPA_HEAD` | on (anything but literally `"false"`) | unset (**on**) | yes (restart) | #178: the SPA shell (`server.js` catch-all, `src/routes/spaHead.js`) carries each route's own `<title>`, description, canonical, robots and og/twitter tags for every user agent; dossiers get "headline · N outlets", search and saved are `noindex`, a merged dossier's canonical is its survivor. Head metadata only; the page body is unchanged. `false` serves `index.html` untouched (rollback). |

## Scheduler / ingestion

| Var | Default | Prod | Runtime-flip | Purpose |
|---|---|---|---|---|
| `ENABLE_REALITY_INDEX` | `true` | default | yes | Master gate for the whole Reality-Index cron block (markets, promoter, breaker, timeline, actors, sentiment, GDELT/USGS/NOAA/ACLED/FRED). |
| `ENABLE_GDELT` / `ENABLE_USGS` / `ENABLE_NOAA` / `ENABLE_ACLED` / `ENABLE_SPORTSDB` / `ENABLE_TMDB` | varies | varies | yes | Per-source ingestion toggles. **USGS/NOAA create article-less machine events; news selection excludes them via `realityIndex/dal/machineEvents.js` (#177). ACLED writes the same kind of row and is not excluded yet.** |
| `SCOOP_PERSISTENT_DATA_DIR` | `backend/data` | set | restart | SQLite location **and, since 2026-08-16, the log directory** (`<dir>/logs`). Prod: `/var/lib/scoop`. Logs previously went to `<repo>/backend/data/logs`, i.e. inside the container, and every `--force-recreate` destroyed them — that erased a day of `VIDEO_SPEC_LOG_JSON` evidence before anyone read it. No compose change was needed: all three services already set this var and already mount `scoop_data` there. Unset (dev) keeps the original path exactly. An **empty** value is treated as unset rather than resolving to `/logs`. |
| `SPEC_LOG_MAX_BYTES` / `SPEC_LOG_MAX_FILES` | `20971520` / `6` (=120MB) | default | restart | Rotation for `video-spec.log`, the spec corpus's **own** ring. Separate from `combined.log` on purpose: that one is 10MB × 10 shared with every other line, so its retention is set by ingestion chatter rather than by the corpus — a busy day would evict the evidence leak 3 is waiting on. Sized against the worst case (hourly render cycle × 8 spec calls × ~30KB, the source text being capped by `VIDEO_FULLTEXT_MAX_CHARS`) ≈ 5.8MB/day, so ~20 days. The ceiling is hard, which is what makes it safe to co-locate with `news.db` on the same volume. |
| `SCOOP_PROCESS_ROLE` | — | set | restart | `web` \| `worker` \| `scheduler`. Determines which crons a container runs. |
| `HOMEPAGE_GROUPING` | `false` | default | yes | Group homepage cards by story. |
| `HOMEPAGE_GROUP_TAU` | `0.86` | default | yes | Grouping threshold. |
| `SOURCE_QUALITY_FLOOR` | `60` | unset | n/a (read by `scripts/sources/source-step.mjs`) | #251: the admission floor for a source step. A candidate joins `config/sources.js` only with a scorer status of `scored`, ≥3 components at or above `MIN_COVERAGE`, and `quality_score` ≥ this. Unscored is not admitted. `source-step.mjs floor --db <copy>` reports the 25th percentile of current active sources; if that is higher, it is the floor to use. Integer 0–100; anything else falls back to 60. |
| `SNAPSHOT_WRITE_BATCH` | `200` | unset (= 200) | yes (read each cycle) | #292: the RI compose cycle (`runMediaSentimentForActiveEvents`, `runRealityIndexCycle`) writes one snapshot per active event; this many events share one SQLite transaction instead of one implicit commit each (`realityIndex/dal/snapshotBatch.js`). `0` = the old per-event autocommit (escape hatch). Negative or non-numeric falls back to 200. A chunk takes the write lock up front (`BEGIN IMMEDIATE`, so a concurrent commit cannot void its writes) and holds it to its commit, so other processes wait on `busy_timeout`; lower it if that wait shows up. Each cycle logs `🧮 snapshot-batch {cycle, events, chunks, batchSize, ms}`. |

## Video autopost (§6.1) — gates, retention, cross-post

The loop is `videoAutopost.runVideoRenderCycle`, enqueued hourly at **`:12`** by the scheduler
and run in the **worker**. See `docs/video-pipeline.md` for why the rules are what they are.

| Var | Default | Prod | Runtime-flip | Purpose |
|---|---|---|---|---|
| `VIDEO_AUTOPOST_ENABLED` | unset (**off**) | **`0` (DrJ, 2026-10-15)** | yes | Master switch. The only thing between built and live. Literal `"1"`. **Off in prod since 2026-10-15**: DrJ stopped automated Shorts because the loop may have caused the YouTube account suspension. Was `1`. Re-enabling it is stop-list item 7 (`docs/engine/full-throttle.md`), so it waits for DrJ. Confirmed `0` in both `worker` and `scheduler` with `printenv` after `up -d`. |
| `VIDEO_SPEC_ENABLED` | unset (**off**) | `1` | yes | Required, *and* `ANTHROPIC_API_KEY` must be set, or the cycle aborts loudly rather than skipping every candidate. |
| `VIDEO_MAX_PER_DAY` | `4` | **`12`** | yes | Rolling-24h publish cap. Not a calendar day — a calendar reset lets a quiet day burst. |
| `VIDEO_MIN_INTERVAL_MS` | `24h / max × 0.8` (≈1.6h at 12/day) | default | yes | Spacing gate. The 0.8 slack gives more opportunities than videos, so a failure costs time rather than a video. |
| `VIDEO_MAX_SPEC_CALLS_PER_CYCLE` | `8` | default | yes | **The money.** Spec calls per cycle. Only incremented at the model call, so a gate that refuses an article before it costs nothing and consumes nothing. |
| `VIDEO_MAX_ATTEMPTS_PER_CYCLE` | `8` | default | yes | **Deprecated name for the above**, still honoured; `VIDEO_MAX_SPEC_CALLS_PER_CYCLE` wins if both are set. It used to count *candidates examined*, which is how a cycle logged `tried 8, produced 0 · spec spend $0.00000` — the whole spend budget consumed without one model call. |
| `VIDEO_MAX_SCAN_PER_CYCLE` | `200` | default | yes | **The work.** Candidates examined per cycle — a backstop, not a policy, since uncounted free refusals otherwise have no bound. Sits at the pool size so it cannot silently cap selection; logs loudly if it ever fires. |
| `VIDEO_CANDIDATE_POOL` | `200` | default | yes | **The sample.** `LIMIT` on the candidate query. Was `VIDEO_MAX_ATTEMPTS_PER_CYCLE × 6` = 48, so the spend budget silently sized the editorial pool. Ordering is `LENGTH(content) DESC`, so the limit takes the longest-bodied articles rather than sampling: measured on one 12h prod window, `LIMIT 48` returned 11 publishers out of the 45 present, `LIMIT 200` returned 31. |
| `VIDEO_MAX_PER_PUBLISHER_PER_CYCLE` | `2` | default | yes | Publisher diversity **at selection**. The publish-time cooldown cannot fix a candidate list already monopolised by one masthead. |
| `VIDEO_PUBLISHER_COOLDOWN_MS` | `24h` | default | yes | Per-publisher gate. Applied as a **set-level prefilter** — evaluated once per publisher before the attempt loop, not once per article, because within a cycle it is a fact about a masthead. |
| `VIDEO_EVENT_COOLDOWN_MS` | `48h` | default | yes | Per-event gate at publish time. |
| `VIDEO_CYCLE_HANG_MS` | `3600000` (1h) | default | yes | A cycle older than this is declared HUNG and a fresh one proceeds. |
| `VIDEO_PENDING_HANG_MS` | `2700000` (45m) | default | yes | A `pending` row older than this counts as a failed attempt in the two-failure retire rule. |
| `VIDEO_BLUESKY_ENABLED` | unset (**off**) | unset | yes | The fourth channel's kill switch. Literal `"1"`. Also needs `BLUESKY_HANDLE` + `BLUESKY_APP_PASSWORD`. |
| `VIDEO_BLUESKY_MAX_PER_DAY` | falls back to `VIDEO_MAX_PER_DAY` (**12** in prod) | unset | yes | Rolling-24h Bluesky cap. `0` is valid and pauses the channel without unsetting the flag. |
| `BLUESKY_VIDEO_MAX_BYTES` | `104857600` (100MB) | default | yes | Hard platform ceiling, asserted **before** the file is read. Our renders are a few MB, so this is a guard against a future format change, not a live constraint. |
| `BLUESKY_VIDEO_MAX_SECS` | `180` (3 min) | default | yes | Hard platform ceiling. The format runs 60–100s (§5), so this is not close to binding today. |
| `BLUESKY_VIDEO_POLL_TIMEOUT_MS` | `120000` (2 min) | default | yes | Wall-clock bound on the transcode poll. On timeout nothing is posted and the error names the jobId; the blob may complete server-side and is orphaned rather than published. |
| `BLUESKY_VIDEO_POLL_INTERVAL_MS` | `3000` | default | yes | Gap between `getJobStatus` polls, clamped to the deadline. |
| `BLUESKY_VIDEO_SERVICE_URL` | `https://video.bsky.app` | default | yes | The video service host — **not** the PDS. Uploads and job status go here. |
| `BLUESKY_VIDEO_SERVICE_DID` | `did:web:video.bsky.app` | default | yes | `aud` for the scoped `getServiceAuth` token. |
| `VIDEO_SUBJECT_VISUALS_ENABLED` | unset (**off**) | **`1` (2026-08-24)** | yes | Whether the PROMPT asks for `photo` and `map` cards. The schema and both renderers know them unconditionally, so this cannot produce a card the pipeline is unable to draw — which is why it gates the prompt rather than the contract. Off: the model is never told the types exist and output is identical to before. `photo` is additionally offered only when the article HAS an `image_url`. **This was off in prod until 2026-08-24, and that made every visual feature inert** — no underlay was requested, so none was fetched, so footage (which only runs in the photo branch) could never fire. Four PRs were built on top of it before anyone checked. It is the gate above `VIDEO_FOOTAGE_ENABLED`, `VIDEO_IMAGE_MOTION_ENABLED` and the source badge: with it off, all three are dead code. |
| `VIDEO_SPEC_LOG_JSON` | unset (**off**) | unset | yes | Log the whole validated spec as JSON, once per generation. Off because a spec is a few KB and every cycle would emit one — but the summary line says how many cards SURVIVED and never what they were, so a prompt change cannot be reviewed from the log alone. Turn on for the first cycle after a prompt change, read it, turn off. `scripts/spec-dry-run.mjs` is the cheaper path when the article can be chosen; this is for seeing what the LIVE cycle produced. |
| ~~`VIDEO_GRAIN_STRENGTH`~~ | **removed 2026-09-03** | — | — | **Gone. There is no film grain in any format.** The flag applied a static `noise=alls=14:allf=u` field to every slide of every automated short, both orientations. Removed on DrJ's ruling — it read as the paper texture already ruled out — and the flag was deleted rather than defaulted to `0`, because a dormant flag is a way back to a look that was decided against. Measured before/after on the 6-slide fixture, same binary: 9:16 went 26.4s / 15.9 MB → 17.4s / 0.47 MB, 16:9 went 30.6s / 20.1 MB → 20.4s / 0.47 MB, and the background's per-pixel stdev went 6.5 → 0. `videoContrast.test.js` fails if a `noise=` node returns to the graph. |
| `VIDEO_ALLOW_PK_DOMESTIC` | unset (**blocked**) | default | yes | Rule 0 escape hatch. Do not set it without reading §Rule 0 of `docs/video-pipeline.md`. |
| `YOUTUBE_PRIVACY` | `public` | default | yes | Written to `video_posts.privacy_status` on publish. |

### Voice direction

Narration pacing and timbre (`videoVoice.js`). **Every default is the value the channel
already shipped on**, so an unset environment is byte-identical to the pre-flag code.

> ⚠️ **The first five invalidate the entire TTS cache.** `cacheKeyFor` digests
> caption + voice + model + settings, so changing any one of them re-synthesises **every
> caption** on the next run at full ElevenLabs price. That is the design — it is what makes a
> tuning change impossible to serve stale — not a regression. `VIDEO_VOICE_GAP_MS` is
> deliberately **not** in the key: it is silence added at assembly, so re-pacing is free.

| Var | Default | Prod | Runtime-flip | Purpose |
|---|---|---|---|---|
| `VIDEO_VOICE_ID` | `21m00Tcm4TlvDq8ikWAM` (Rachel) | default | restart | Takes precedence over the older `ELEVENLABS_VOICE_ID`, which is still honoured beneath it. |
| `VIDEO_VOICE_MODEL` | `eleven_turbo_v2` | default | restart | The TTS tier. Not validated against a list — ElevenLabs adds and retires models faster than this file changes, and an allowlist would reject the next good one. ⚠️ **`eleven_v3` accepts `speed` and ignores it** (measured 2026-08-11: 0.7 and 1.2 both produced 7.00s), which silently disables `VIDEO_VOICE_SPEED` — slide duration *is* audio duration. Takes precedence over `ELEVENLABS_MODEL_ID`. |
| `VIDEO_VOICE_SPEED` | `1.05` | default | restart | ElevenLabs range 0.7–1.2. Out-of-range warns and falls back rather than 422-ing mid-render. |
| `VIDEO_VOICE_STABILITY` | `0.5` | **`0.60`** | restart | Range 0–1. **`0` means zero** — it is ElevenLabs' most expressive setting, not "unset". Prod is **not** on the code default. Higher stability trades expressiveness for consistency, which is half of why the narration reads as automated — the other half is the caption register (see `videoSpecWriter` rule 5b). ⚠️ Changing this **invalidates the whole TTS cache**, so move it in the same deploy as any caption-register change rather than paying for two refills. |
| `VIDEO_VOICE_SIMILARITY` | `0.75` | default | restart | `similarity_boost`. Range 0–1, `0` means zero. |
| `VIDEO_VOICE_GAP_MS` | `0` (**inert**) | default | restart | Trailing silence per caption — the pause *between ideas* that separates documentary pacing from podcast pacing. Extends slide duration by exactly itself; capped at 5000. Measured clean at 400ms against both the drift gate and the state-collapse rule (`docs/video-pipeline.md` §2). |
| `ELEVENLABS_VOICE_ID` | — | unverified | restart | Pre-existing, undocumented, also read by `ttsService`. Kept as a fallback so adding `VIDEO_VOICE_ID` cannot repoint the voice as a side effect. |
| `ELEVENLABS_MODEL_ID` | — | unverified | restart | Same: kept beneath `VIDEO_VOICE_MODEL`. Both names produce an **identical** cache key for the same value, so they are interchangeable rather than two caches. |

**Changing the model costs more than changing a setting.** It rolls the cache like the others,
but the model also carries its own per-character rate — so switching tiers re-buys the entire
corpus at the *new* price. Verified 2026-08-11: with everything at defaults the key is
`2d080f87…`; setting `VIDEO_VOICE_MODEL=eleven_multilingual_v2` moves it to `c281f131…`.

### TTS provider — ElevenLabs or self-hosted Kokoro (2026-09-26)

Which engine voices the **automated Shorts** (`videoVoice.js`). Kokoro-82M (Apache 2.0) runs as
the `tts` service in `docker-compose.production.yml` — CPU image, pinned by tag + digest,
internal network only (`http://tts:8880`, no published port), `mem_limit 3.5g`, `cpus 1.0`.
**The longform films are not affected by any of this**: `longform/engine/narrate.mjs` keeps its
own ElevenLabs call and reads `VIDEO_VOICE_ID`, which is why Kokoro has its own names.

Every `VIDEO_VOICE_*` var above is **ElevenLabs-only** and is ignored while Kokoro speaks.

| Var | Default | Prod | Runtime-flip | Purpose |
|---|---|---|---|---|
| `VIDEO_TTS_PROVIDER` | `elevenlabs` | default (**`kokoro` once flipped**) | recreate | `kokoro` \| `elevenlabs`. The only thing that selects the provider — never the presence of a key. Case-insensitive; an unknown value warns and uses `elevenlabs`. Under `kokoro` the cycle's voice gate no longer needs `ELEVENLABS_API_KEY`. Flipping back is this one line. |
| `VIDEO_TTS_KOKORO_VOICE` | `bm_george` | default | recreate | Kokoro voice (British male — DrJ's pick, 2026-09-26). In the Kokoro cache key and in the design-key fingerprint. |
| `VIDEO_TTS_KOKORO_SPEED` | `1.0` | default | recreate | Kokoro speed, range 0.5–2 (out of range warns and falls back). In the Kokoro cache key. Slide duration *is* audio duration, so this paces the whole Short. |
| `VIDEO_TTS_KOKORO_URL` | `http://tts:8880` | default | recreate | The compose service. Only change it for a sandbox or a moved service. |
| `VIDEO_TTS_KOKORO_TIMEOUT_MS` | `60000` | default | recreate | Per-caption timeout (`AbortSignal.timeout`), range 1000–300000. Longer than ElevenLabs' 30s because synthesis shares a 2-vCPU box with the render: measured ~1× real time on one core (24s of audio in 23.8s), and Short captions run 5–15s. A timeout costs that one video: `🔊 kokoro failed: timeout after …ms`. |
| `VIDEO_TTS_FALLBACK` | unset (**off**) | unset | recreate | `elevenlabs` = if Kokoro fails, voice that caption with ElevenLabs instead (logged, and the clip is cached under ElevenLabs' key, never Kokoro's). **Off by default on purpose**: a silent fallback would hide a broken Kokoro behind a bill — and with no credits, behind a 401 that names the wrong provider. Off, a Kokoro failure logs `🔊 kokoro failed: <reason>` and that Short is skipped (`SKIP produce: kokoro failed: …`). |

**Caches never mix.** ElevenLabs clips keep their exact key (`2d080f87…` for the pinned test
caption — unchanged by this work), so flipping back finds the 7-day ElevenLabs cache intact.
Kokoro clips use their own key (caption + `kokoro` + model + voice + speed). The design-key
fingerprints (`VIDEO_BUILDER_FINGERPRINT`, `SHOT_BUILDER_FINGERPRINT`) fold in `kokoro|<voice>`
only when Kokoro is selected — under ElevenLabs they are byte-identical to before.

**Word timings.** Kokoro times its *spoken* tokens after normalising the text ("$83 million" →
`eighty-three million dollars`, "2027" → `twenty twenty-seven`, punctuation as tokens).
`alignKokoroWords` maps them back onto the caption's own words, so the sidecar has the
ElevenLabs shape exactly: one `{word, start, end}` per whitespace word, caption spelling,
seconds. Rewritten words are placed between their directly-timed neighbours, and the log says how
many (`🔊 kokoro: 17/21 words timed directly, 4 placed between them`).

**Pronunciation overrides** (not an env var — a list in code,
`backend/src/services/ttsPronunciations.js`, one line per name: `{ word: "Xi", say: "Shee" }`).
Kokoro is sent the respelled text; the captions keep the original spelling, because the word
mapper matches Kokoro's tokens against the respelling and writes back the caption's own word.
Starts with `Xi → Shee` and `E.ON → ee-on` (both measured wrong on v0.9.0, both right after).
Whole-word and case-sensitive (`Xi`, not `XI` or `Xinhua`); `word` must be one word. Kokoro
only. Editing the list re-voices just the captions it touches — the respelled text enters the
Kokoro cache key only when it differs from the caption.

**Spend.** The cycle summary line now ends `· tts kokoro $0.00 (N chars)` or
`· tts elevenlabs N chars` (characters only — the per-character price depends on the plan and
is not invented). Cache hits are free and not counted.

**Boot.** Every worker process logs once at start whether it can reach the service:
`🔊 tts: provider=kokoro voice=bm_george · tts service http://tts:8880 reachable (…ms)`. That
line is an **error** only when Kokoro is the selected provider and is unreachable.

`SLIDE_TAIL_SECS` (`VIDEO_SLIDE_TAIL`, `0.3`) is **not** the same knob: it is the mechanical
margin that stops the last consonant being clipped by the cut. Shortening the editorial gap
must never be able to clip a slide, so the two stay separate numbers.

### Queue lock durations

BullMQ's default `lockDuration` is **30s**, renewed at half that. A video render takes one to
three minutes, so it relied on ~12 consecutive renewals landing on a shared event loop that
carries measured multi-second blocks. It did not: prod logged *"could not renew lock"* then
*"Missing lock … moveToFinished"* every cycle.

The damage was subtler than it looks. Duplicate renders were already prevented by
`videoAutopost`'s process-local `cycleInFlight` guard — **unless the worker restarted**, which
removes the guard and gives a genuine duplicate render and duplicate LLM + ElevenLabs
spend. Routinely it corrupted bookkeeping: the job DID publish, then failed `moveToFinished`,
so BullMQ recorded a failure for a cycle that succeeded. And a job stuck `active` with a dead
lock makes the next dispatch log *"already active — dedup held"* and **not run** — the shape of
the outage that once froze three queues.

| Var | Default | Prod | Runtime-flip | Purpose |
|---|---|---|---|---|
| `ENRICH_IMAGE_MAX_AGE_MS` | `172800000` (48h) | default | yes | How old an article may be and still be fetched **for its image alone**. The content criterion is deliberately **not** time-boxed — content feeds the event graph and video full-text, where an older article is still worth having; an image is only ever read by the social card, and both posting queries use a **12h** window, so this is 4× the window it serves. It also stops the widened selection eating itself: a page with genuinely no `og:image` can never be satisfied and unbounded would be re-picked every 15 minutes forever. |
| `QUEUE_LOCK_MS_VIDEO_RENDER` | `600000` (10 min) | default | restart | The render cycle. Sized for minutes of work plus the polls and the mandatory 30s Threads wait the channel work adds. |
| `QUEUE_LOCK_MS_INGESTION` | `120000` (2 min) | default | restart | |
| `QUEUE_LOCK_MS_VIDEO` | `120000` | default | restart | |
| `QUEUE_LOCK_MS_ENRICHMENT` | `120000` | default | restart | |
| `QUEUE_LOCK_MS_SOCIAL` | `120000` | default | restart | |
| `QUEUE_LOCK_MS_ANALYSIS` | `120000` | default | restart | |
| `QUEUE_LOCK_MS_REALITY_INDEX` | `600000` (10 min) | default | restart | Raised from 2 min on 2026-08-13: `events-promote-singleton` kept losing its lock. ⚠️ **That job id names the JOB, not the queue** — there is no `events` queue; five jobs share `reality-index`. **INTERIM, and unlike the render fix it treats the symptom**: `eventPromoter.js` has zero `await`s and `eventBreaker.js` is synchronous throughout, so promoter + a six-pass breaker sweep is ONE uninterrupted block and the renewal timer cannot fire at all while it runs. Measure `background_job_runs.duration_ms` before going further. |

⚠️ **`queueLockDuration` is keyed by the queue NAME STRING, not the `QUEUE_NAMES` key.** They
differ for the two that matter most — `videoRender` is `"video_render"`, `realityIndex` is
`"reality-index"`. Keying it the other way looks correct and silently gives the render queue
the 2-minute fallback. A test asserts every consumed queue resolves.

`maxStalledCount` stays at BullMQ's default **1** — one retry, not a loop.

### Orientation

| Var | Default | Prod | Runtime-flip | Purpose |
|---|---|---|---|---|
| `VIDEO_ORIENTATION` | `vertical` | default | restart | `vertical` (1080×1920) or `horizontal` (1920×1080). **The daily loop now renders vertical** — Shorts and Reels are the only surfaces that push video to people who have not heard of the channel, and a vertical MP4 under the length limit uploaded through the existing YouTube API *is* a Short. No new upload path. `VIDEO_ORIENTATION=horizontal` is the one-line revert. An unrecognised value **throws** rather than defaulting, because a typo silently rendering 16:9 into a vertical pipeline produces a letterboxed stripe that looks deliberate. |

The 16:9 layouts are frozen, not deleted — `backend/_stateHashes.mjs` proves it by sha256 over
every state of every card type. Safe-area margins for 9:16 live in
`backend/src/services/videoGeometry.js` with a comment naming what each is protecting against;
they are **unverified against real platform chrome** as of 2026-08-12.

### Slide motion

| Var | Default | Prod | Runtime-flip | Purpose |
|---|---|---|---|---|
| `VIDEO_IMAGE_MOTION_ENABLED` | unset (**off**) | unset | restart | Slow push-in on the **image layer only** — mount, photo or locator map — while the type overlay stays pixel-static above it. Distinct from `VIDEO_SLIDE_DRIFT_ENABLED` below, which moved the whole frame *including text* and was removed for exactly that reason; that decision is untouched and still proved by the assembler suite, because every assertion pinning it describes slides with no underlay. A zoom, not a pan: an animated integer crop stalls and snaps 2px at these rates unless supersampled 4× (16× the pixels), whereas a rescale resamples continuously. The plate is laid out at canvas × (1+`VIDEO_IMAGE_ZOOM`) and the zoom runs 1.0→1+ZOOM, so it never upscales. Each state animates its own slice of one continuous move, so both sides of every crossfade sit at the same scale. Measured on a rendered slide: image region 42.5 dB PSNR static vs 14.0 dB with motion; type region inf dB static. |
| `VIDEO_IMAGE_ZOOM` | `0.06` (6%) | default | restart | Push-in amount for the flag above. 6% across a whole slide is deliberately restrained — a mount is an object with margins and a drop shadow, and too large a zoom crops it. **Wants eyeballing against a real mount before anything defaults on.** `0` removes the motion path entirely rather than adding a zero-amplitude one. |
| `VIDEO_SLIDE_DRIFT_ENABLED` | `0` (**static**) | default | restart | The slow whole-frame pan across each slide. **Off** — DrJ, 2026-08-12: eye-straining under text. `1` restores it. Progressive state reveals (`xfade`) are unaffected either way. With the pan off the 4× supersample is skipped too; the 2% overscan is kept and cropped dead centre, which is the midpoint the pan used to average out to. |
| `VIDEO_MUSIC_BED_ENABLED` | unset (**off**) | `1` | restart | Procedural score bed under the automated shorts, ported from the long-form engine's v4 bed (synthesis verbatim; arrangement generalized from six film chapters to the short's cold-open → build → turn → kicker shape). The turn card strips the music to 0.40 — the pull-back is what makes the argument land. Sidechain-ducked under narration, loudnorm to −14 LUFS, limiter last. **The level balance is set by the `VIDEO_MUSIC_BED_*` rows below, all added 2026-09-16 after the shipped mix measured the bed 13.5 dB ABOVE the voice with the duck never engaging.** Renders in <1s per video (pure ffmpeg synthesis, no assets, no licensing). A bed failure never costs a video: the caller logs and ships the unscored file. Dark until eyeballed live per house convention. |
| `VIDEO_MUSIC_BED_UNDER_DB` | `-12` | default | restart | How far under the **measured** narration loudness the bed is staged, in dB — the level you hear IN THE GAPS. Not a fixed gain: `scoreShort` measures both stems and derives the bed's gain per video, so the balance holds when `VIDEO_VOICE_ID` changes. **This is the flag that fixes "the music is too loud."** Measured at the default: bed 17.5 dB under the voice during speech, 4.0 dB lift in the gaps. Before this existed the bed sat **13.5 dB ABOVE** the voice, because `buildBed`'s `alimiter` auto-levels the bed to the ceiling and nothing compared the two stems. Range −40…0. |
| `VIDEO_MUSIC_BED_DUCK_THRESHOLD` | `0.02` | default | restart | Sidechain threshold, in **LINEAR AMPLITUDE** (ffmpeg's unit — `0.02` is −34 dBFS), against a key normalised to `VIDEO_MUSIC_BED_KEY_REF_LUFS`. The shipped value was `0.12` (−18.4 dBFS) while the narration key sat near −30 dBFS, so it was **11.9 dB below threshold and the compressor never opened**: measured median gain reduction 0.00 dB across 164 speech windows. Reading this number as if it were dB is the trap. Range 0.001…0.5. |
| `VIDEO_MUSIC_BED_KEY_REF_LUFS` | `-20` | default | restart | The loudness the sidechain **key** is normalised to before the threshold is applied. The key is a control signal only — this gain reaches no output — and it exists so one threshold is correct for every TTS voice instead of one. Range −40…−6. |
| `VIDEO_MUSIC_BED_DUCK_RATIO` | `2.5` | default | restart | Sidechain ratio. Unchanged from the original: the bed is meant to step back under speech, not disappear. With the threshold corrected this yields ~9.5 dB of reduction under speech. Range 1…20. |
| `VIDEO_MUSIC_BED_VOICE_LEVEL` | `1` (**on**) | default | restart | Levels the narration (gain → compressor → peak ceiling) before the mix. **Required by the bed fix, not cosmetic.** A −27.5 LUFS / −6.1 dBTP narration needs +13.5 dB to reach −14 LUFS, which loudnorm **cannot do linearly** — it silently falls back to the dynamic gain ride the 2026-08-30 fix exists to eliminate, and `linear=true` in the filter string does not reveal it. The old too-loud bed hid this by carrying the programme loudness itself. `0` restores the unlevelled narration and, with it, the dynamic fallback. This **does** make the read more even; that is the trade and it is deliberate. |
| `VIDEO_MUSIC_BED_VOICE_TARGET_LUFS` | `-18` | default | restart | Where the narration is gained to before compression. The **achieved** loudness is then re-measured and the bed staged against that, because the compressor and limiter pull the level back below the requested target (measured −19.74 for an −18 target). Range −30…−6. |
| `VIDEO_MUSIC_BED_VOICE_CEILING_DB` | `-6` | default | restart | Peak ceiling for the levelled narration, in dBFS. Sets the crest factor the mix hands loudnorm, which is what decides whether linear normalisation is possible. Range −20…−1. |
| `VIDEO_MUSIC_BED_VOICE_RATIO` | `6` | default | restart | Compression ratio in the voice leveller. Range 1…20. |
| `VIDEO_MUSIC_BED_ENCODE_HEADROOM_DB` | `1.5` | default | restart | How far **below** the −2.0 dBTP delivery target the mix is encoded, to leave the AAC encoder room for inter-sample overshoot. Measured: a mix leaving loudnorm at exactly −1.99 dBTP came back from the encoder at **+0.67** — 2.66 dB of overshoot. Because overshoot is content-dependent, `scoreShort` also **measures the encoded file** and re-encodes once with the excess removed if it is still over; if it is over after that it logs loudly rather than shipping silently. Range 0…12. |
| `VIDEO_SHOT_ENGINE_ENABLED` | unset (**off**) | unset | restart | Master switch for the shot engine (`docs/briefs/shot-engine-shorts.md`): every phase of it ships dark behind this flag and it flips only after DrJ rules on the three offline samples (Phase 6). Today it implies `VIDEO_WORD_CAPTIONS_ENABLED`, and it makes the spec writer emit a **shot list** on every card (`shots: [{anchor, kind, subject, source_intent}]`, `videoShotList.js`) which the schema then REQUIRES: every anchor verbatim in its caption and in order, the first on the caption's opening words, at most three shots a card, at most two `punch` shots a video, kind/intent pairs from a closed table, and an estimated average shot length of 3.0 s or less (caption words at `VIDEO_SPEC_WPM`). Failures are spec-level and take the normal single retry. Off, the prompt is byte-identical. It also gates the **resolver ladder** (`services/shots/`, Phase 3): reuse (`shot_assets`, migration 038) → incident candidates → Commons video (transcodes, vision-picked in-points, banner crops) → open-web news photos → Commons/Wikidata photos → Esri satellite → Natural Earth map → stock (abstract only) → card. It also switches `produceVideo` to the **shot renderer** (Phase 4, `shots/shotVideo.js` + `backend/shotengine/`) and turns on **pre-resolve**: a rate-gated render cycle writes the NEXT short's spec and resolves its shots into a plan (`<data>/shot-plans/`, 6 h TTL); when the slot opens the cycle takes the plan — no second spec call, no resolution. Later phases add to what it gates. Gated on the literal string `"1"`. |
| `VIDEO_SHOT_RESOLVE_BUDGET_S` | `300` | unset | restart | Per-video time budget for the shot resolver. A Commons clip costs 20–190 s (polite seeks + a vision call; measured 24 Sep 2026) and the render job holds a 10-minute lock, so past the budget the Commons-video rung is skipped and the cheaper rungs still run. Floor 30. |
| `SHOT_ENGINE_PYTHON` | `python3` | set by the image: `/opt/shotengine/bin/python` | recreate | The interpreter for the shot engine's Python render step (`backend/shotengine/render.py`). The Dockerfile builds a venv with pinned numpy / Pillow / headless OpenCV and sets this; only read when `VIDEO_SHOT_ENGINE_ENABLED=1`. |
| `SHOT_METRICS_RETENTION_DAYS` | `14` | unset | restart | How long the shot engine's per-short metrics records and contact sheets (`<data>/shot-metrics/<day>/`) are kept; swept at worker startup. Floor 2. |
| `DIGEST_RECIPIENT_EMAIL` | unset (no digest) | set (DrJ) | restart | Recipient of the owner digests: the X-post digest (09:00 UTC) and the **shot-engine shorts digest** (07:56 UTC — yesterday's published shorts with metrics, missed bars and an inline 12-frame contact sheet each; no-op when nothing was published by the shot engine). Needs SMTP_*. Preview: `GET /scoop-ops/video/digest/preview?day=YYYY-MM-DD`; send: `POST /scoop-ops/video/digest/send-now`. |
| `VIDEO_WORD_CAPTIONS_ENABLED` | unset (**off**) | unset | restart | Word-by-word burned captions on the automated shorts (`videoWordCaptions.js`): chunks of up to three words at y 1190, the word being spoken in lime, Anton with a black stroke. Timed off the per-word alignment `videoVoice` already caches (#141) — a clip with no timings (cached before timestamps, or the plain-endpoint fallback) gets **no** captions on that slide rather than guessed ones. A chunk whose words are all in the card's own display type is suppressed. Drawn as satori PNG strips and overlaid, so it needs neither libass nor drawtext. A failure costs that slide its captions, never the video. Also on when `VIDEO_SHOT_ENGINE_ENABLED=1`. Gated on the literal string `"1"`. |
| `VIDEO_THUMBNAIL_ENABLED` | unset (**off**) | unset | restart | Custom poster frame for the automated shorts, 1080x1920, rendered through the **same satori + resvg path as the slides** so it cannot drift from the frames it fronts. Before this, every platform picked its own frame — YouTube at random, Instagram from `thumb_offset: 1000` (whatever is on screen at 1.0s, usually the title mid-animation). **The picture is NOT chosen here**: the thumbnail reuses the subject visual `produceVideo` already resolved, and never searches for one of its own — a second selection path is a second thing that can disagree with the spec's declared subject. No subject visual resolved → type on the house ground, which is a correct thumbnail, not a degraded one. **The hook is constrained to the centre 1080x1080** because Instagram centre-crops a Reel cover to a square on the profile grid, so a bottom-anchored hook is one nobody browsing ever reads. Wired per platform: YouTube `thumbnails.set` after upload (~50 quota units, against the same 10,000/day budget as the 1,600-unit upload); Instagram `cover_url` on the Reels container (replaces `thumb_offset`, which Meta ignores when a cover is given); Facebook `cover_url` at the `/video_reels` finish phase — **whether that surface accepts one is UNCONFIRMED** (developers.facebook.com is unreachable from the build network), so it is sent optimistically and the call retries without it on a parameter-specific rejection, which settles the question in the logs on the first published Reel. Rule 0 still gates the upload: the thumbnail is drawn from the same spec and subject visual the video was gated on, and is set only after that gate has passed. A thumbnail failure never costs a video — `renderThumbnail` returns null and the platforms keep their own frames. Gated on the literal string `"1"`. |
| `VIDEO_FOOTAGE_ENABLED` | unset (**off**) | unset | restart | Open-licence stills for slides whose photo could not be built — **fallback only**, never a substitute for the article's own image, because the publisher chose that image to illustrate this story and no keyword search beats an editor. **Verified provenance only**: NASA and DVIDS where the crediting branch is a US service, both public domain under 17 U.S.C. §105. This is deliberately narrower than the `video-factory` skill's `footage-search` tool, which also ranks *declared* and *unverified* tiers — those tiers require a human to read a licence, and nobody is watching at `:12`. **Wikimedia Commons is excluded on purpose**: the only endpoint carrying a machine-readable licence (`commons.wikimedia.org/w/api.php`, `iiprop=extmetadata`) resets the connection from our networks, and the REST endpoint that *is* reachable returns no licence field at all. A rights check against an unreachable endpoint is not a check. Credits the actual owner on-screen and in the log; never the article's publisher. |
| `VIDEO_STOCK_CUTAWAYS_ENABLED` | unset (**off**) | unset | restart | Stock cutaways: a 1.5-3s clip from the **curated library** replaces the slide inside its own segment, while the narration continues over it. Gates BOTH halves together — the prompt rule that offers the `visual` field, and the render-time lookup that consumes it — so the model is never asked for something nothing will read. **Selection is a lookup, never a search**: `visual` resolves by exact subject-class or tag match against `manifest.json`, and an unmatched noun yields no cutaway plus a log line naming it (that log is the acquisition backlog). Every selectable asset was marked kept by a human and graded before it could be chosen. At most 2 per video, never consecutive, one contributor each, least-recently-used first. **Independent of `VIDEO_SUBJECT_VISUALS_ENABLED`** — it gates `photo`/`map`, which cutaways do not use. Suppressed entirely for a headline `isSensitiveHeadline` flags. Requires the library synced to `<SCOOP_PERSISTENT_DATA_DIR>/stock-library/` and migration 031; with either missing the feature degrades to zero cutaways rather than failing a render. |
| `VIDEO_STOCK_CUTAWAY_SECS` | `2.2` | default | restart | How long a cutaway holds, in seconds. Clamped to **1.5-3.0**: under 1.5s reads as a flash rather than a shot, over 3s stops being a cutaway and becomes a bed. Out-of-range and unparseable values fall back to 2.2 **loudly** — `0` is not a way to disable the feature, the flag above is. The value is also clamped against the slide's own length, so a cutaway can never outlast the slide it sits inside and total video duration is identical with cutaways on or off. |
| `VIDEO_INCIDENT_MEDIA_ENABLED` | unset (**off**) | unset | restart | Incident media: verified-and-cleared eyewitness footage rendered as a cutaway. Enters **#121's mechanism**, not a second compositing path — an incident asset is a cutaway with a different provenance, so the assembler cannot tell the two apart. Gated on the literal string `"1"`. Independent of `VIDEO_STOCK_CUTAWAYS_ENABLED`: the two share the render path and the per-video ceiling, and where both could fill a beat **incident wins** (true-to-story beats subject illustration; stock is the bottom rung of the source ladder). Nothing renders without all four of: `status='cleared'`, a non-empty `credit_text`, a treated file on disk, and `render_approved=1` — the last being one operator tap per asset, enforced in `assertRenderable` rather than only in the queue, so a render path that skipped the queue still cannot draw an untapped asset. **⚠️ THIS FLAG CURRENTLY HAS NO CONSUMER (verified 2026-08-28).** `incidentMediaEnabled()` is called by nothing: `videoAutopost.js` does not import `incidentCutaways`, so `selectIncidentCutaways`/`mergeCutaways`/`assertColdOpen` have zero callers outside the module and its tests. Selection and rendering are therefore inert **by construction, not by flag** — setting this to `0` or leaving it unset changes no behaviour, and setting it to `1` would also change none. The ledger is **not** inert: `/scoop-ops/incident/*` is mounted unconditionally in `server.js`, so anyone holding the admin token can intake, verify, clear and approve candidates today. Wiring the selector into the render loop, and gating the router mount on this flag, are both still to do — until then treat this row as describing the design, not the running system. |
| `VIDEO_INCIDENT_COLD_OPEN_SECS` | `0.8` | unset | restart | No third-party footage may START inside this many seconds of a video. Frame 0 autoplays in feed and is what every platform grabs as a thumbnail, and the first incident render opened on full-bleed borrowed material with the masthead suppressed — simultaneously the first thing a viewer sees, the still that represents the video everywhere it is listed, and the weakest Lane 3 position available. Enforced in two places: selection skips beats it can prove are inside the window, and `assertColdOpen` **throws** at assembly where the real slide start times are known. The second is the authoritative one — selection's fallback (exclude slide 0) is a heuristic when start times are not supplied. Applies to **borrowed** material only. Our own licensed stock is not third-party material representing the event, and since Gate F (2026-08-28) neither is own material: `coldOpenProtected` exempts clearance basis `owner`, because a framed clip of ours with the masthead intact is a news channel opening on its own footage. `grant`, `fair_use`, an unrecognised basis and a pick with no asset all stay protected — the relaxation is scoped, and a test fails if it is ever lifted generally. |
| `INCIDENT_QUARANTINE_RETENTION_HOURS` | `168` (7 days) | unset | restart | How long an **undecided** candidate's media is kept in `<SCOOP_PERSISTENT_DATA_DIR>/incident-quarantine/`. Retention keys on **ledger state, not mtime**, because a card is a cache and a quarantined candidate is evidence: `killed`/`uncleared` bytes are swept promptly (the row survives — it is the record of why, and what stops a re-acquire), `candidate`/`verifying` are swept once past this window, and `verified`/`clearing`/`cleared`/`constructed` are **held** — the poster may have deleted the post and our copy may be the only one. The sweep is capped per run, skips filenames it does not recognise rather than guessing, and reports count **and** bytes so "it ran" and "it did something" are distinguishable. |
| `GOOGLE_VISION_API_KEY` | unset | unset | restart | Cloud Vision `WEB_DETECTION`, used **only** to gather prior-appearance evidence for a human to rule on. $3.50/1,000 images, first 1,000/month free. **It cannot decide anything**: the API returns the pages an image appears on and no date for any of them, and the Phase 2 rule needs a date — so `checkPriorAppearance` has no branch that returns a pass, and a test walks every shape of input including a successful search that found nothing. Unset means the check reports **unmeasured**, which is not the same as clean and is reported differently; `makeReverseSearch()` returns `null` rather than a stub resolving to `[]` precisely so that distinction survives. |
| `VIDEO_FOOTAGE_MAX_WHITE` | `0.20` (20%) | default | restart | Rejects a candidate whose 128×128 downscale is more than this fraction near-white (>236 on all channels). Not an aesthetic filter — it detects **figure layout**, a picture set on a white page with labels around it. Found live: a search for "Hurricane Michael" returned, top-ranked and perfectly relevant, a SMAP wind-speed *grid*; a wildfire search returned a four-panel AVIRIS figure with a spectrum plot. Neither says "chart" anywhere in its metadata, so the word test cannot catch them. Measured on those four results: figures **32%** and **48%** near-white, genuine satellite imagery **0.8%** and **2.0%**. The default sits inside that gap. Fails **open** — an image ffmpeg cannot decode is unproven, not proven bad, and `buildMount` fails on the same file moments later anyway. |
| `VIDEO_FOOTAGE_MAX_PROBES` | `3` | default | restart | How many candidates may be resolved and pixel-probed per query before giving up. Bounds the cost of a topic with many near-misses. When the budget is hit the count of unexamined candidates is logged rather than passed over silently. |
| `VIDEO_FOOTAGE_CACHE_HOURS` | `24` | default | restart | TTL for the per-topic footage cache under `<SCOOP_PERSISTENT_DATA_DIR>/footage-cache`. **Misses are cached too, and matter more** — most news topics have no NASA or DVIDS coverage at all, so the miss is the common answer and the one worth not re-asking every hour while a story sits in the window. `0` disables caching. |
| `VIDEO_FOOTAGE_MAX_AGE_DAYS` | `0` (**no window**) | default | restart | Optional hard recency cutoff on the DVIDS query (`from_date`). Left off because a hard cutoff turns "old picture" into "no picture", and a five-year-old photograph of the right place still beats a black slide. Recency is applied as a **ranking** instead: DVIDS is asked for `sort=date`, and NASA — whose API has no sort parameter — has its already-gated candidates re-ranked newest-first. Newest is a tiebreak among acceptable pictures, never a reason to accept an unacceptable one. Measured effect on live NASA results: "flooding in Pakistan" moved 2010 → **2022**, "volcanic eruption in Iceland" moved a 2014 EO-1 frame → **the March 2024 eruption**. |
| `VIDEO_FOOTAGE_DATE_BADGE_DAYS` | `60` | default | restart | Footage older than this is **dated on screen**, as a second line under the corner credit (`AIR FORCE / DVIDS` / `SEP 2025`). From the GPS study: archive material carries a visible date, and this is the rule that makes recency *ranking* honest rather than merely preferential — ranking newest-first cannot conjure a recent picture, and plenty of stories have no rights-clean image newer than years old. An undated 2022 flood photograph under a 2026 flood story tells the viewer something untrue. Month and year only: the claim is "this is not from now", and a precise day implies a precision the story does not turn on. Renders on a **second line** rather than appended, because `AIR FORCE / DVIDS · JUN 2022` is 28 characters and that length is exactly how the credit ran through the SCOOPFEEDS wordmark in the first place. Undated, malformed and future-dated assets get **no** label — inventing one would be worse than omitting it. The article's own photograph is never dated: it was published with the story. |
| `DVIDS_API_KEY` | unset | **set (2026-08-24)** | restart | Free self-signup at `api.dvidshub.net` (log in, then `/accounts`). **Without it NASA is the only live source**, which limits `VIDEO_FOOTAGE_ENABLED` to earth-observation imagery — weather, fire, flood, volcano — and finds nothing for most news. **Verified live 2026-08-24**: search, the `sort=date` ordering, and the `/asset` endpoint's `results.image` all behave as documented; a "hurricane response" query returned an Air Force Hurricane Hunters photograph dated six days earlier. Branch distribution measured over 400 results: Air Force 30%, Navy 25%, **Joint 17.5%**, Army 11%, Civilian 8%, Marines 5%, Coast Guard 4.5% — so the US-service filter accepts about **75%**. `Joint` is excluded deliberately: the sampled Joint items included National Guard units on state active duty, whose works are state rather than federal and carry no §105 exemption. Note DVIDS' own terms also warn that some material is owned by non-DoD parties **regardless of any copyright marking**, so the branch test is a strong heuristic and not a guarantee. |
| `VIDEO_TIKTOK_ENABLED` | unset (**off**) | unset | restart | Fifth surface on the same rendered MP4. Runs after the YouTube upload is recorded, never throws, and cannot reach `markVideoFailed` or `isQuotaExceeded` — a TikTok failure must not make the article selectable again and publish a **second** YouTube video. Raw-bytes upload (PUT to an upload URL, then poll a `publish_id`), so like Facebook Reels and Bluesky it leaves nothing for the 48h sweep to race; `hasPendingUrlFetchPublish` is deliberately **not** widened. Needs migration **028**. |
| `VIDEO_TIKTOK_PRIVACY` | `SELF_ONLY` | default | restart | `PUBLIC_TO_EVERYONE` \| `MUTUAL_FOLLOW_FRIENDS` \| `FOLLOWER_OF_CREATOR` \| `SELF_ONLY`. This was a **hardcoded constant**, and the comment beside it ("upload as private first") read as caution when it was really a restriction: an unaudited client is *refused* any other value by TikTok (`unaudited_client_can_only_post_to_private_accounts`). **The app has since been approved** — `creator_info` returned `["PUBLIC_TO_EVERYONE","MUTUAL_FOLLOW_FRIENDS","SELF_ONLY"]`, verified live 2026-08-24 — so it is now a genuine editorial choice and lives in config. The default stays private: an approval that makes something possible is not an instruction to do it. **An unrecognised value falls back to `SELF_ONLY` rather than being passed through** — an env var one character wrong must not be the reason something goes public. The level in force is logged on every post, because nothing else in the log would reveal it. |
| `VIDEO_TIKTOK_MAX_PER_DAY` | `6` | default | restart | Rolling-24h cap, same shape as the Facebook/Instagram caps. Rolling rather than calendar, because a midnight reset lets a quiet day burst. |
| `VIDEO_X_ENABLED` | unset (**off**) | unset | restart | Sixth surface on the same rendered MP4. Same never-throws contract as the other cross-posts. Raw-bytes upload (INIT/APPEND/FINALIZE + a processing poll), so nothing on our server outlives the call and `hasPendingUrlFetchPublish` is **not** widened. Needs migration **029** and four `X_*` credentials. |
| `VIDEO_X_MAX_PER_DAY` | `6` | **`12` (2026-08-26)** | restart | Rolling-24h cap. Also a **spend** cap: X is pay-per-use since Feb 2026, so this is the only thing bounding the bill. Raised from 6 to match `VIDEO_MAX_PER_DAY`: at 6 the loop rendered twelve videos a day and X silently stopped halfway with `x=skipped, daily cap 6/6`, which reads as a failure and is not one. 12 × $0.015 ≈ **18¢/day**. |
| `X_API_KEY` / `X_API_SECRET` / `X_ACCESS_TOKEN` / `X_ACCESS_SECRET` | unset | unset | restart | OAuth **1.0a** user-context credentials from developer.x.com. 1.0a rather than OAuth 2.0 deliberately: X's OAuth-2 refresh tokens **rotate on every use** and must be persisted before the next call, and this runs in three containers off one env file — a rotating secret that must be written back is the shape that already bit the TikTok token. 1.0a access tokens never expire and never rotate. The signature implementation is verified against X's own published example vector (`tnnArxj06cWHq44gCs1OSKk/jLY=`) in `xClient.test.js`. |

**No links, on purpose.** X abolished its free tier in Feb 2026; posting is **$0.015 per post — or $0.20 if the post contains a link**, a 13x surcharge. At ~313 videos/month that is $4.70 against $63, and X downranks link posts anyway, so the expensive option also performs worse. The site belongs in the profile bio. `xClient.assertNoLink` **refuses** a link at the call boundary rather than trusting callers, because a post with a link succeeds identically to one without — the difference only ever shows up on a bill. This is therefore the one channel that does not use `buildDescriptionCredit` (whose job is to put the article URL above the fold); the publisher is **named** instead, and `xSafePublisher` strips a trailing TLD so a genuine masthead like **Investing.com** is credited as "Investing" rather than billed as a link.
| `VIDEO_CHANNEL_BUDGET_MS` | `300000` (5 min) | default | restart | **Ceiling, not the budget itself** — the real budget is a share of whatever remains of the job's BullMQ lock, divided by the channels still to run (`channelBudget`). A fixed value cannot work: this budget starts when the CHANNEL starts, while `QUEUE_LOCK_MS_VIDEO_RENDER` (10 min) starts when the JOB starts and the render burns 4–5 minutes of it first. On 2026-08-25 the lock expired before a 5-minute Threads budget could fire, BullMQ abandoned the job silently — no rejection, no catch, no log — and Bluesky, TikTok and X were never attempted. Hard ceiling on ONE cross-post attempt, so a slow channel cannot consume another's turn. The cross-posts run in sequence inside a single guard, and on **2026-08-25** a video published, Facebook posted, Instagram went `pending` on a fetch with no timeout, and **Threads / Bluesky / TikTok / X were never attempted at all**. The worker was not deadlocked — it moved on to other cron work and left that chain parked forever, the row stuck `pending` and the MP4 pinned by `hasPendingUrlFetchPublish`. Exceeding the budget rejects; the channel's own never-throws guard records the failure and the chain proceeds. Floored at 30s. |
| `SOCIAL_FETCH_TIMEOUT_MS` | `60000` (60s) | default | restart | Per-request timeout for every outbound social call. **Node's `fetch` has no timeout**, and four of six clients (Instagram, Threads, Bluesky, TikTok) called it with no `AbortSignal` at all — a stalled connection waited forever. TikTok's byte upload gets its own 5-minute budget rather than this. Necessary but **not sufficient** on its own: a client making fifteen individually-bounded calls in a poll loop still runs for minutes, which is what `VIDEO_CHANNEL_BUDGET_MS` bounds. |
| `X_HEADLINE_CARDS_ENABLED` | unset (**off**). On only for the literal strings `1` and `true` (case-insensitive). `false`, `0`, empty and any other value stay off. | unset (**off**) | restart the worker (compose recreates it) | **Dr J, 10 Nov 2026: stop automated headline cards to @scoop_feeds.** Gates `runXTextCycle` (`xTextPoster.js`), the job that posts `📰 <headline> … Source: <outlet>` plus the rendered photo. The scheduler still enqueues `x.text.post` at `10,40 * * * *`; the worker returns `{status:"off"}` and does not call the X API. **Not sufficient on its own** — `X_TEXT_POST_ENABLED` must also be exactly `1`. Does **not** gate film clips (`VIDEO_X_ENABLED` / `videoToX`), `scripts/manualPost.mjs`, the long-form publisher, the 09:00 email digest, or queue generation. |
| `X_TEXT_POST_ENABLED` | unset (**off**) | documented here as unset. The public timeline's pairs at :10 and :40 UTC match `dispatchXTextCycle`, which only posts when this is `1`, so the running worker is behaving as if it is `1`. That value is not in the repo (it would be in the VPS `backend/.env`, which compose injects, or `~/.scoopfeeds.env`). **Unverified from this checkout.** | restart | Second switch for the same headline-card cycle. **No longer sufficient by itself** (10 Nov 2026): with `X_HEADLINE_CARDS_ENABLED` off, `1` here logs a refusal and posts nothing. Still required, exactly `1`, before the new flag can turn cards back on. The queue has existed for months as a **paste-by-hand** workflow — generated from published articles, emailed to the founder — and could not simply be switched on, for three reasons. **(1)** Every post carries `https://scoopfeeds.com/article/…?utm_source=social_x`; correct for a pasted post, ruinous for an automated one at **$0.20 against $0.015**, and `assertNoLink` would refuse every one. The link is stripped (ours only — a genuinely quoted URL is left for the guard to refuse loudly rather than silently rewritten). **(2)** 785 posts were generated in a single day and 1,203 are pending; draining the backlog is a bill and a spam flag at once. **(3)** A six-hour-old take on a news story is worth nothing. |
| `X_TEXT_MAX_PER_DAY` | `8` | default | restart | Rolling-24h ceiling on text posts, counted in POSTS not items — a 4-part thread spends 4. Also the spend cap: 8 × $0.015 ≈ **12¢/day**. A thread that does not fit the remaining budget is **not begun**, because a half-posted thread reads worse than none and the missing part cannot be inserted later. |
| `X_TEXT_MAX_AGE_HOURS` | `6` | default | restart | Only posts generated within this window are eligible. A hard filter, not a sort: the backlog is a record of what was offered, not a queue to drain. Anything older is left to the existing 02:00 stale sweep. |
| `X_TEXT_ARTICLES_PER_CYCLE` | `2` | default | restart | How many distinct articles one cycle may draw from, so a single busy publisher cannot take the whole day's budget. |

### Artifact retention

All three are swept at **worker startup** (`workerProcess.js` → `sweepAtStartup()`), not on a
cron. ⚠️ Until 2026-08-04 nothing called that function, so none of these values had any
effect — see the note in `docs/video-pipeline.md` §8.

| Var | Default | Prod | Runtime-flip | Purpose |
|---|---|---|---|---|
| `VIDEO_MP4_RETENTION_HOURS` | `48` | default | restart | MP4 window. Long enough to inspect a bad upload; YouTube holds the copy that matters. |
| `VIDEO_TTS_RETENTION_DAYS` | `7` | default | restart | TTS clip cache window. |
| `VIDEO_FRAMES_DIR` | `os.tmpdir()/scoop-video-frames` | default | restart | Frame scratch. **Must stay off the persistent volume** — a leaked render is ~120 files. |
| `VIDEO_TTS_CACHE_DIR` | `<persist>/tts` | default | restart | TTS clip cache location. |

### Facebook cross-post

Every published video is also uploaded **natively** to the Scoopfeeds page as a normal page
video post (`POST /{page-id}/videos`), in the same cycle, immediately after the YouTube
upload. Best-effort: a Facebook failure is logged loudly and recorded in
`video_posts.facebook_status`, and can never fail, retry or undo the YouTube upload.

| Var | Default | Prod | Runtime-flip | Purpose |
|---|---|---|---|---|
| `VIDEO_FACEBOOK_ENABLED` | `0` (**dark**) | *set at ship* | yes | Kill switch. Off = nothing attempted and nothing recorded (`facebook_status` stays NULL). |
| `VIDEO_FACEBOOK_REELS_ENABLED` | `0` (**dark**) | default | yes | **Separate** kill switch for the Facebook **Reels** surface, independent of the feed cross-post above. Two surfaces, two failure modes: one flag would enable the unproven one as a side effect of the proven one. Requires `VIDEO_ORIENTATION=vertical` to be meaningful — a 1920×1080 MP4 on `/video_reels` is the wrong shape for the surface. |
| `VIDEO_INSTAGRAM_REELS_ENABLED` | `0` (**dark**) | default | yes | Instagram Reels. **URL-fetch surface** — Meta pulls the MP4 from `/scoop-ops/videos-gen/file/:articleId`, so it needs that route reachable and the sweep hold below. |
| `VIDEO_INSTAGRAM_MAX_PER_DAY` | tracks `VIDEO_MAX_PER_DAY` (so **12** in prod) | default | yes | **`0` means zero**, not unset. |
| `VIDEO_INSTAGRAM_MAX_SECS` | `90` | default | yes | Reels duration ceiling, checked against the **measured** file. The format runs 60–100s (§5), so this is an **edge the pipeline reaches**, not a margin — a video one second over is rejected by Meta at publish time, after the container exists and the URL has been fetched. |
| `VIDEO_THREADS_ENABLED` | `0` (**dark**) | default | yes | Threads video. Also URL-fetch, and the slowest of the four. |
| `VIDEO_THREADS_MAX_PER_DAY` | tracks `VIDEO_MAX_PER_DAY` (so **12** in prod) | default | yes | **`0` means zero**. |
| `THREADS_VIDEO_WAIT_MS` | `30000` | default | yes | **Mandatory** wait between container creation and publish, on top of the status poll. Unconditional, not a fallback for a slow poll. This half-minute of deliberate sleep inside the render job is why `QUEUE_LOCK_MS_VIDEO_RENDER` had to be fixed first. Note this is a *different timer* from the poll budgets below — it runs only after the poll has already succeeded, so raising it does nothing for a container that never reported FINISHED. |
| `THREADS_VIDEO_POLL_ATTEMPTS` / `THREADS_VIDEO_POLL_GAP_MS` | `24` / `5000` (=120s) | default | yes | Status-poll budget for the **video** container. Every Threads video used to fail `container not ready after 12000ms` because this path ran on the image budget below — sized by "most posts go FINISHED within 1-2 seconds", which is true of fetching a JPEG and false of fetching *and transcoding* an MP4. **120s is a deliberate over-estimate**: the poll had never once succeeded, so there was no measurement to size it from. `waitForFinished` logs the elapsed time on success (`🧵 threads video container … FINISHED after Nms`) — narrow this from those logs rather than from another guess. |
| `THREADS_IMAGE_POLL_ATTEMPTS` / `THREADS_IMAGE_POLL_GAP_MS` | `8` / `1500` (=12s) | default | yes | Status-poll budget for the **image/text** container. Unchanged from the single shared budget it was split out of. The split is the point: one stopwatch served two surfaces with different physics, so tuning video would silently have moved images — the same shape as `MAX_ATTEMPTS` once sizing both the spec budget and the candidate pool. |
| `VIDEO_PENDING_FETCH_HOLD_MS` | `86400000` (24h) | default | restart | How long a **pending** Instagram/Threads publish may hold its MP4 **beyond** the 48h retention. Measured past retention, not from mtime — measuring it from mtime makes the guard a no-op, since anything old enough to sweep is already past a 24h window. Bounded so a crash mid-publish cannot pin a file forever. |
| `VIDEO_FACEBOOK_MAX_PER_DAY` | falls through to `VIDEO_MAX_PER_DAY` (so `12`) | default | yes | Independent rolling-24h cap. **`0` means zero**, not unset — throttling to nothing is one env line. |
| `FACEBOOK_PAGE_ID` | — | set | restart | Numeric page id, not the username. |
| `FACEBOOK_PAGE_TOKEN` | — | set | restart | Page token. Needs `pages_manage_posts` + `pages_read_engagement` + **`pages_show_list`** — the third is required by `/videos` and its absence appears only at upload time. |
| `FACEBOOK_VIDEO_MAX_MB` | `200` | default | yes | Single-request upload ceiling. Renders are ~2 MB; above this the code refuses rather than silently 400ing, and Meta's Resumable Upload API is the answer, not a bigger number. |
| `FACEBOOK_VIDEO_TIMEOUT_MS` | `120000` | default | yes | Upload timeout. `fetch()` has none by default and a stall would hold the cycle open until the hang guard fires. |

> ⚠️ **The page token cache outranks the env var.** `facebookClient._loadToken()` reads
> `<persist>/facebook-token.json` **first** and only falls back to `FACEBOOK_PAGE_TOKEN`.
> Rotating the env var without deleting that file is a no-op. Delete it on rotation.

> ⚠️ **Verify a page token with `/me`, never with `/{page-id}?fields=name`** — the latter
> returns the page's public name for *any* valid token, including one scoped to a different
> page. See `docs/video-pipeline.md` §8 for the check and the incident.

> ⚠️ **The Graph API version is pinned and expires.** `facebookClient.js` pins `v26.0`
> (released 2026-07-29). Meta does not hard-fail an expired version — it silently routes to
> the oldest live one, so this drifts without an error. Versions live ~2 years.

### Legacy `video_jobs` publisher — separate pipeline

`videoPublisher.js` + `runVideoPublishCycle` (hourly) publish **short-form** jobs from the
`video_jobs` table to YouTube Shorts / IG Reels / FB Reels / TikTok. Unrelated to the
autopost loop above and gated off in prod.

| Var | Default | Prod | Runtime-flip | Purpose |
|---|---|---|---|---|
| `VIDEO_AUTO_APPROVE` | unset (**off**) | `0` | yes | Auto-promote `ready` jobs to `review_approved`. Off = human review only. |
| `VIDEO_AUTO_APPROVE_MIN_CREDIBILITY` | `8` | default | yes | Auto-approval credibility floor. |
| `VIDEO_AUTO_APPROVE_MAX_AGE_HOURS` | `24` | default | yes | Auto-approval staleness limit. |
| `ENABLE_INPROCESS_VIDEO_CRON` | `false` | default | restart | Runs the legacy generator in-process on the web container. Parsed as the string `"true"`. |

**Not listed here, on purpose:** the render-tuning vars (`VIDEO_FPS`, `VIDEO_DRIFT_*`,
`VIDEO_CROSSFADE_SECS`, `VIDEO_SLIDE_TAIL`, `VIDEO_SPEC_MODEL`, `VIDEO_SPEC_WPM`,
`VIDEO_SPEC_*_CHARS`, `VIDEO_*_MAX_OUTPUT_TOKENS`, `VIDEO_FULLTEXT_*`, `VIDEO_TTS_TIMEOUT_MS`).
They change how a video looks or costs, never whether or where one publishes, and all run on
their code defaults in prod.

## Liveness — dead-man switches and cycle health

**An in-process check cannot report a dead process.** Every staleness check in
`socialPublisher`/`videoAutopost` runs only when the cycle it monitors runs, so a runner that
stops firing produces exactly one warning — at recovery, from the cycle that finally ran.
That is what these external checks are for: the monitor notices the *absence* of a ping,
which no code inside the absent process can do.

Three **independent** checks, one per cycle. Each fires a start/success pair: `{url}/start`
on entry, `{url}` only on clean completion, so a wedged cycle shows as a start with no
success. `{url}/fail` is pinged when the cycle *knows* it is broken. All are no-ops when
unset — and log a one-time "no external dead-man switch" line at first use so an unarmed
monitor is visible in the boot log rather than indistinguishable from a healthy one.

| Var | Default | Prod | Runtime-flip | Purpose |
|---|---|---|---|---|
| `SOCIAL_HEARTBEAT_PING_URL` | unset (**no switch**) | **set** | restart | Social posting cycle. Runs `*/30` **from a host crontab**, not node-cron — see the social note below. |
| `VIDEO_HEARTBEAT_PING_URL` | unset (**no switch**) | **set** | restart | Video render/publish cycle (`videoAutopost`), hourly at **`:12`**. |
| `RADIO_PING_URL` | unset (**no switch**) | unset | restart | ScoopFeeds Radio state builder. Pinged on **completion only** (no `/start`), ~12×/hour at `:00,06,10,15,21,25,30,36,40,45,51,55`. |
| `VIDEO_OUTCOME_PING_URL` | unset (**no switch**) | unset — **DrJ creates the check, grace 2–3h** | restart | The OUTCOME switch: pinged from the video cycle's end, but the verdict comes from `video_posts` — rows published in the last `VIDEO_OUTCOME_WINDOW_HOURS` → success, none → `/fail` with the last-publish age and cycle shape. Exists because the cycle dead-man ran green through two zero-output outages (2026-08-12, 2026-08-30 — cause upstream of the runner both times; the second short-circuited at the daily cap without attempting a spec). Piggybacked on the cycle so a dead runner pages by silence and a starved one pages immediately. A deliberate pause (`VIDEO_AUTOPOST_ENABLED` unset) goes silent rather than lying success — pause the monitor alongside the loop. |
| `VIDEO_OUTCOME_WINDOW_HOURS` | `6` | unset (code default) | restart | The outcome window, measured not chosen: 30 days of publishes show healthy gaps at p50 2.0h / p90 3.0h; every gap over 6h in that window was an outage or a deliberate pause. |
| `INGESTION_HEARTBEAT_PING_URL` | unset (**no switch**) | **set** | restart | RSS ingestion, **`2,32`** — the **root** cycle; breaking-push hangs off it. |

> ⚠️ **These minutes have moved once and will move again.** The 2026-08-09 collision fix
> restaggered every dispatch cron (ingestion `*/30`→`2,32`, video autopost `:07`→`:12`, video
> ingestion `:00`→`:09`) and this table was not updated with it — which sent a later
> investigation looking for a fault in code that had none. **If you move a cron in
> `scheduler.js`, update these rows and re-check the monitor's expected period in the same
> change.** `scheduler.cronCollision.test.js` now parses this table and fails on drift.

**Verified against the monitor 2026-08-11**: all three checks green. Ingestion period 30m /
grace 1h, social period 30m / grace 1h, video period 2h / grace 3h. Note the grace windows are
far wider than the cycles they cover (ingestion runs ~57s), so these checks catch a runner
that *stops*, not one that runs slowly.

> **No alert state, cooldowns or dedupe table exists in this repo, deliberately.** The
> external monitor already does edge-triggering, dedupe and the re-arm ceiling, and does
> them across restarts and deploys, which an in-process table cannot. Rebuilding it here is
> how the per-platform staleness warning became something to ignore.

**`/fail` — the failure a dead-man switch cannot see.** A cycle can run on schedule,
complete, and ping success while every unit of work inside it fails; a dead YouTube token
kept the video loop green for 17h that way. So a cycle that threw, aborted on config, or in
which **every attempt failed at the same stage** pings `/fail` with the stage and reason
instead of success. One article failing is a bad news day; 8 of 8 failing identically is a
dependency.

| Var | Default | Prod | Runtime-flip | Purpose |
|---|---|---|---|---|
| `VIDEO_FAIL_PING_MIN_ATTEMPTS` | `3` | default | yes | Floor before uniformity means anything — at n=1 it proves nothing. |
| `VIDEO_FAIL_PING_IGNORE_STAGES` | *empty* (every stage counts) | default | yes | Comma-separated stages excluded from the check. **`spec` is the one to reach for** if quiet nights start paging — see the note below. |
| `SOCIAL_FAIL_PING_MIN_ATTEMPTS` | `2` | default | yes | Lower floor: social runs ~6 platforms, not 8 articles. |

> ⚠️ **`spec` is the ambiguous stage.** A real run on 2026-08-03 rejected 8 of 8 candidates
> as "too thin" — a candidate-*ordering* defect, since fixed by the length-first `ORDER BY`.
> A recurrence would be a regression worth paging on, but a genuinely thin news hour reads
> identically from inside the cycle. Shipped counting it, per the incident-not-a-bad-news-day
> rule; if it pages on quiet nights, `VIDEO_FAIL_PING_IGNORE_STAGES=spec` is the whole fix.
> Healthy declines are **already** excluded on the social side (cadence guard, no candidate,
> everything filtered, not configured) — those are not attempts.

**In-process staleness thresholds** (these log; they do not ping):

| Var | Default | Prod | Runtime-flip | Purpose |
|---|---|---|---|---|
| `VIDEO_CYCLE_STALE_MS` | `10800000` (3h = 3 missed hourly runs) | default | yes | **New.** The video cycle had hang detection only, so a loop that stopped being dispatched had no signal at all — no start to go stale, no error, no failed row. |
| `SOCIAL_CYCLE_HANG_MS` | `900000` (15m) | default | yes | A social cycle that started and never completed. |
| `VIDEO_CYCLE_HANG_MS` | `3600000` (1h) | default | yes | Same, for the render loop. |
| `SOCIAL_TAIL_TIMEOUT_MS` | `600000` (10m) | default | yes | Bounds how long the social tail can hold ingestion's `isRunning` guard. Social must never be able to stop ingestion. |

Registered heartbeats in `system_heartbeats`: `social_cycle` (stale 90m, hang 15m),
`video_cycle` (stale 3h, hang 1h), and `breaking_push`.

> ⚠️ **`breaking_push` is written by four call sites and read by none**
> (`breakingNewsPusher.js:133/158/161/170`). It is a heartbeat with no consumer — the same
> shape as `sweepAtStartup()` before it was wired: the recording works, nothing acts on it,
> and the surface *looks* monitored. Left as-is deliberately; noted so it is a decision
> rather than an oversight. Detached broadcast failures are currently invisible.

## Dispatch observability + queues

The scheduler enqueues; the worker runs. Ingestion stopped dispatching twice in one day and
left **nothing** in the log — the only ingestion line lived inside `enqueueSingletonJob`
*after* four unbounded Redis awaits, so "the cron never fired" and "the cron fired and hung"
were indistinguishable and two successive diagnoses were argued from an absence of evidence.

`runDispatch` now logs **START before the first await**, then OK-with-elapsed or
FAIL-with-reason, so the three cases separate themselves:

| Log seen | Meaning |
|---|---|
| no START at all | the cron is not firing — look at node-cron, not at Redis |
| START, then nothing (plus a STUCK line) | the task hung; the enqueue deadline names which await |
| START then `dispatch failed` | it threw, with the reason attached |

| Var | Default | Prod | Runtime-flip | Purpose |
|---|---|---|---|---|
| `DISPATCH_STUCK_MS` | `60000` | default | yes | A dispatch pending this long logs `STUCK`. Set **above** `QUEUE_ENQUEUE_TIMEOUT_MS` so an enqueue hang surfaces as a named rejection first and this only fires for a hang elsewhere. |
| `QUEUE_ENQUEUE_TIMEOUT_MS` | `10000` | default | yes | Per-await deadline inside `enqueueSingletonJob` (`getJob` / `getState` / `remove` / `add`). **Rejects naming the step, queue, job and jobId — never retries.** A hang turned into a silent retry is the same failure wearing a hat. |
| `QUEUE_CONCURRENCY_SOCIAL` | `1` | default | restart | **Strictly 1.** `socialPublisher`'s single-flight guard is process-local, so a second concurrent consumer would not see it and both would post. |
| `QUEUE_CONCURRENCY_RADIO` | `1` | default | restart | **Keep at 1.** One state file, one writer: two radio builders would each write atomically but could land out of order, an older state replacing a newer one. |
| `QUEUE_LOCK_MS_RADIO` | `120000` | default | restart | BullMQ lock for the radio state build. A build is seconds; two minutes keeps a hung one from holding the slot. |
| `QUEUE_CONCURRENCY_NEWSLETTER` | `1` | default | restart | **Keep at 1.** The Morning Scoop confirmation reminder (`confirmReminder.js`) stamps each row after its send; two concurrent cycles would read the same unstamped rows and both mail them. |
| `QUEUE_LOCK_MS_NEWSLETTER` | `300000` | default | restart | BullMQ lock for the reminder cycle (at most 50 SMTP sends). Five minutes covers a slow relay; a lapsed lock re-runs the job. |

> ⚠️ **`assertRedisAvailable` does no I/O.** It is `Boolean(REDIS_URL)` plus a `REQUIRE_REDIS`
> throw — no socket, no PING, no connection object. It cannot hang and cannot be affected by
> `enableOfflineQueue`. The `maxRetriesPerRequest: 1` connection a few lines below it in
> `redis.js` belongs to `getRedisStatus()`, a different function that really does ping. The
> two are adjacent and have been conflated once already in an outage post-mortem, costing a
> round of debugging aimed at the wrong layer.

**Producer connections do not buffer.** The `bullmq-queues` connection is now created with
`enableOfflineQueue: false`. With ioredis's default (`true`), an `add()` issued while the
socket is down is queued and **never settles** — not resolved, not rejected — taking the
dispatch promise with it. A producer wants to be told it cannot reach Redis; the caller can
skip a cycle, it cannot un-wait. Worker connections keep the default, because they hold
blocking reads across reconnects and would throw on ordinary blips.

**Social is decoupled from ingestion.** It was a tail step inside `runIngestionCycle`, which
coupled them both ways: a wedged social cycle held ingestion's `isRunning` flag, and — the
one that kept recurring — any ingestion fault took all six platforms down with it. It now has
its own queue (`social`), its own singleton job (`social.post.all`) and its own worker
consumer. `scheduler.js` registers a `15,45` cron for it — offset a quarter-hour after
ingestion so fresh articles are available, but unaffected if that tick failed, hung, or never
dispatched.

> ⚠️ **That `15,45` cron does not run in prod.** `ENABLE_AUTO_SOCIAL=false` on the server, so
> the node-cron registration is skipped entirely (the scheduler logs `📣 Social posting cron
> NOT registered`). The live schedule is **`*/30` from a host crontab** invoking
> `runSocialCycleWithTimeout`. Both paths reach the same cycle and the same heartbeat check,
> so the monitor cannot tell them apart — but `15,45` is the *code default*, not what fires.
> Read `crontab -l` on the host before reasoning about social timing.

| Var | Default | Prod | Runtime-flip | Purpose |
|---|---|---|---|---|
| `AUTOPOST_UNBLOCK` | unset (**X, Facebook, Instagram, YouTube and Threads all stopped**) | unset | yes (read on every post) | **DrJ, 1 Dec 2026: stop all automated posts to X, Facebook, Instagram, YouTube and Threads; leave Bluesky as it is.** Enforced in code by `services/autopostKillSwitch.js`, checked inside each platform client's post function, so every automated path (this social cycle, X headline cards, Shorts autopost and its cross-posts, the publish-and-approve cycle, the render-worker publish route, the long-form loop) refuses before anything is sent, whatever its own flag says. Comma-separated platform names listed here are let through again. Setting it is DrJ's decision, not the engine's. Bluesky, LinkedIn, Pinterest, TikTok and the radio live streams are not affected. `scripts/manualPost.mjs`, run by hand, is not blocked. |
| `ENABLE_AUTO_SOCIAL` | `true` | **`false`** | restart | Gates **cron registration**, not a step inside ingestion. Off in prod because social is driven from the host crontab instead. |
| `SOCIAL_TAIL_TIMEOUT_MS` | `600000` (10m) | default | yes | Still bounds the cycle. Kept: it no longer protects ingestion, but it stops one wedged run holding the worker's social slot. |

## Scheduler cron offsets — why the minutes are what they are

⚠️ **Minute offsets in `scheduler.js` are load-bearing. Do not "tidy" them back to `*/30`.**

### The live schedule of the monitored cycles

These four are the ones an external check watches, and therefore the ones whose documented
timing has to be true. The 2026-08-09 restagger moved three of them and this file was not
updated with it; the table below is **parsed and asserted** by
`backend/src/services/scheduler.cronCollision.test.js`, so it can no longer drift silently.

<!-- cron-map:start — machine-read by scheduler.cronCollision.test.js. Keys are dispatch function names. -->

| Dispatch | Live schedule | Registered by |
|---|---|---|
| `dispatchIngestionCycle` | `2,32 * * * *` | `scheduler.js` |
| `dispatchVideoCycle` | `9 * * * *` | `scheduler.js` |
| `dispatchVideoRenderCycle` | `39 * * * *` | `scheduler.js` |
| `dispatchSocialCycle` | `*/30` | host crontab — `ENABLE_AUTO_SOCIAL=false` skips the `15,45` node-cron |
| `dispatchXTextCycle` | `10,40 * * * *` | `scheduler.js` |
| `dispatchConfirmReminderCycle` | `47 * * * *` | `scheduler.js` |

<!-- cron-map:end -->

⚠️ **`dispatchVideoRenderCycle` moved :12 → :39 on 2026-08-13.** :12 shared a minute with
`dispatchUsgsCycle`, and :13 fires `dispatchEventPromoterCycle`, whose cycle blocks the
worker's event loop for a **measured 10,245ms** — inside the 15s BullMQ lock-renewal window a
render was relying on. :39 is the only fully-free minute that also opens the longest
worker-quiet run (:37–:41) and keeps 4 minutes' clearance from the promoter. Paired with
`QUEUE_LOCK_MS_VIDEO_RENDER` (10 min), see below.

The social row is the one that cannot be checked against source, and it is marked so
deliberately rather than omitted: `scheduler.js` really does contain a `15,45` registration,
it simply never runs in prod. A reader who finds `15,45` in the code and stops there gets the
wrong answer, which is exactly the trap this row exists to spring.

`node-cron@3.0.3` re-arms every task with a fixed `setTimeout(matchTime, 1000)` **after** the
callback returns, and matches on an exact **one-second window** (`time-matcher.js` compares
`getSeconds()`; a 5-field expression expands with seconds `= "0"`). The look-back loop that
would recover a missed tick is gated on `recoverMissedExecutions`, which defaults to `false`
and is not passed. So the tick must *land* inside its second, the period is always ≥1000ms,
and the drift never self-corrects.

Measured directly against 3.0.3:

| Effective tick period | Result |
|---|---|
| ~1015ms (idle) | every pattern fires |
| ~1065ms (moderate event-loop lag) | 83% for one pattern |
| ~3023ms (heavy lag) | **zero firings, every pattern** |

So a cron sharing its minute with a cycle that blocks the loop does not fire *less often* —
it stops. Production, 18h of scheduler logs: `video autopost dispatch START` **18/18**, every
other dispatch **0**. `:07` was the only dispatch minute with no heavy in-process neighbour.

**The fix was structural**: `runAnalysisCycle`, `runEventsCycle`, `runPolymarketCycle` and
`runUsgsCycle` now run in the **worker** (queues `analysis` and `reality-index`), per the
codebase's own rule that the scheduler only enqueues. Offsets are the second layer.

`src/services/scheduler.cronCollision.test.js` asserts the invariant — **no dispatch cron may
share a minute with an in-process cron** — plus a snapshot count of in-process crons, so
adding one is a decision rather than an accident.

**`recoverMissedExecutions: true` is not the fix.** Measured: it recovers 0% → 100% under
heavy lag, but **double-fires** under light lag. On non-idempotent cycles that is a worse
failure than the one it solves.

| Var | Default | Prod | Runtime-flip | Purpose |
|---|---|---|---|---|
| `QUEUE_CONCURRENCY_ANALYSIS` | `1` | default | restart | **Strictly 1** — `runAnalysisCycle` guards itself with a process-local `isRunning` flag a second consumer would not see. |
| `QUEUE_CONCURRENCY_REALITY_INDEX` | `1` | default | restart | **Strictly 1** — events / polymarket / usgs / promoter / RI-compose share this queue and contend for the same tables. |
| `CRON_SLOW_MS` | `500` | default | yes | A cron holding the loop synchronously this long is logged. **500ms, not 5s**: on the 2-core prod host that is already half a node-cron match window, and only one cycle in the fleet ever crossed 5s. |
| `LOOP_STALL_MS` | `1500` | default | yes | Excursion threshold for the stall/freeze line. The **distribution** (p50/p95/max/drift/heap) is logged every window regardless — an excursion-only alarm reported one event in 90 minutes while nearly every cron was missing ticks. |
| `LOOP_LAG_WINDOW_MS` | `60000` | default | yes | Reporting window for the lag distribution. |

**Six cycles have been moved from the scheduler to the worker, each after being MEASURED
holding the event loop** — never on suspicion:

| Cycle | Measured hold | Caught by |
|---|---|---|
| `runRealityIndexComposeCycle` | 5,481ms, 4 ticks missed, 41% on CPU | timer instrumentation (`+540s` boot pulse) |
| `runEventPromoterCronCycle` | 10,245ms | cron instrumentation |
| `runAnalysisCycle` / `runEventsCycle` / `runPolymarketCycle` / `runUsgsCycle` | — | the `:00`/`:30` collision map |

> **A theory that did not survive measurement**, recorded so it is not revived: *"runNoaaCycle
> blocks the social cron."* NOAA sits at `4,14,24,34,44,54` and never appeared in the slow
> list. Proximity in the minute map is not evidence.

> **`cpu_shares` is PARKED, not adopted.** 4096/512 was staged to protect the scheduler from
> the worker's renders. A later reading showed scheduler 0.04% / worker 111% mid-render, and
> the earlier 103% scheduler reading was a transient snapshot. Weighting is aimed at a
> contender that is not contending. See the comment in `docker-compose.production.yml`.

## Social cards (`cardRenderer`)

These three were live in prod and documented nowhere. Prod values below were established
**empirically** on 2026-08-14 by fetching `/api/cards/*` from scoopfeeds.com and reading the
returned PNG headers — not from the server `.env`. Re-confirm against the host before relying
on them for anything irreversible.

| Var | Default | Prod | Runtime-flip | Purpose |
|---|---|---|---|---|
| `CARD_STYLE` | `legacy` | **`scoopfeeds`** | yes | Selects the carousel visual identity. `scoopfeeds` = 4:5 (1080×1350) near-black + lime Anton headlines; anything else = legacy 1080×1080. **Only `carousel1-7` change size**; `og`/`square`/`story` are identical under both. Proven set in prod because `/api/cards/carousel1/*.png` returns 1080×1350. Requires the bundled Anton font — flipping it on without Anton correctly 503s the card routes rather than shipping fontless headlines. The 7-slide event carousel **refuses to render** under any other value. |
| `LONGFORM_MAX_CLIP_MB` | `500` | unset | yes | Largest single footage download an unattended run accepts, checked against the resolver-reported content-length BEFORE downloading (NASA ~orig renditions of hour-long recordings run to gigabytes). Unknown size is not refused on size — the probe owns the quality verdict. |
| `PEXELS_API_KEY` | unset | *(was set — now unread)* | n/a | **No longer read by any code path.** Until 2026-08-14 this enabled Pexels stock backgrounds on `og`/`story`. That step has been removed from the cascade entirely: a category-keyed stock query is never *relevant* and on hard news is sometimes offensive (observed: the same globe photo on an 800m final and a cyber-attack story; a stock bar chart on a West Bank displacement story). `src/services/stockPhoto.js` is retained but has no importers. Clearing the key from prod `.env` is safe and is the recommended cleanup. |
| `CARD_USE_ARTICLE_PHOTO` | — | — | — | **Retired 2026-08-14.** Gated article photos on `square`/`carousel1` because resvg-js v2.6.x on Hostinger's shared linux-x64 container rasterised embedded JPEGs as transparent. The project has since moved to a KVM VPS and the bug does not reproduce there (verified: live prod `og` cards embed a `data:image/jpeg`). The flag no longer exists; the article-photo cascade is unconditional for `og`/`square`/`story`. |

**Card imagery is now one ordered cascade** with no env switch: `image_url` upscaled →
`image_url` verbatim → candidates mined from the article body → typographic. Sensitive
headlines (`editorialSensitivity.js`) skip straight to typographic.

Two measured caveats, both from a 100-article live-prod sample:

- **The body-mining rung is inert today.** `articles.content` is stored as plain text — 0% of
  sampled prod articles contain any HTML — so `extractImageCandidatesFromHtml` can never
  match. The code is kept because it costs nothing and works the moment `content` holds
  markup, but it contributes **0%** right now. Do not count it as a working fallback.
- **Photo rate is ~50%**, not the ~75% `image_url` population would suggest. The gap is 29%
  of articles carrying no `image_url` at all (ABC Australia and The Hindu are the bulk) and
  ~14% whose URL is a signed thumbnail too small to use (the Guardian's `?width=140`, which
  cannot be upscaled because the `s=` signature covers the query).

> ⚠️ **The `Accept` header is load-bearing.** `tryFetchImage` deliberately does **not**
> advertise `image/webp` or `image/avif`. Satori can embed only JPEG and PNG, and the
> Guardian, The Hill and ARY all content-negotiate — they return WebP for a URL ending in
> `.jpg` when webp is offered. Measured: advertising webp made **50% of all fetches**
> unusable and was the single largest cause of a typographic fallback. Re-adding those
> tokens silently halves the photo rate with no error anywhere.

## Undocumented-var audit

`262` distinct `process.env.*` reads in `backend/`; `backend/.env.example` covered `77`.
The behaviour-critical gaps are now covered above and mirrored into `.env.example`. The
remaining undocumented names are third-party credentials and per-integration tuning
(social posting, TTS/video, translation, affiliate IDs) — self-describing, and several are
for features that are off. If you add a var, add it here **and** to `.env.example`.

## Long-form autopost (#75-#80)

The unattended 7-10 minute film loop. Separate from the shorts loop in every
respect: its own table (`longform_posts`), its own cadence, its own gates.

| Var | Code default | Prod | Reload | Notes |
|---|---|---|---|---|
| `LONGFORM_AUTOPOST_ENABLED` | unset (**off**) | unset | yes | Master switch. The only thing between built and live. Literal `"1"` — `"true"` and `"yes"` do NOT enable it. |
| `LONGFORM_MAX_PER_WEEK` | `3` | unset | yes | **Rolling** 7-day cap, not calendar — a calendar week lets a quiet week burst. **`0` means zero** and pauses the channel without unsetting the master flag (`parseInt("0") \|\| 3` would have made this 3; see the comment in `longformCycle.js`). |
| `LONGFORM_MIN_ARTICLES` | `8` | unset | yes | Depth floor. A film is not a long short. |
| `LONGFORM_MIN_SOURCES` | `4` | unset | yes | Distinct sources. Ten articles from one wire are one article. |
| `LONGFORM_MIN_SPAN_MS` | `3 days` | unset | yes | Durability floor — a one-day flash is not a story. |
| `LONGFORM_MIN_DEMAND` | `6` | unset | yes | Search-demand floor. A topic below it is skipped with a logged reason, never forced. |
| `LONGFORM_SCRIPT_ENABLED` | unset (**off**) | unset | yes | Dark ship for script generation. With it off the model is not called at all. |
| `LONGFORM_SCRIPT_ATTEMPTS` | `2` | unset | yes | Bounded retries on STRUCTURAL problems only. An ungrounded figure is never retried into. |
| `LONGFORM_STORYBOARD_ENABLED` | unset (**off**) | unset | yes | Dark ship for storyboard generation. |
| `LONGFORM_STORYBOARD_ATTEMPTS` | `3` | unset | yes | Same bounded-retry contract as the script. |
| `QUEUE_CONCURRENCY_LONGFORM` | `1` | unset | restart | **STRICTLY 1.** The rolling weekly cap is a global count — two concurrent cycles would both read "under cap" and both publish a film. |
| `QUEUE_LOCK_MS_LONGFORM` | `30 min` | unset | restart | ~3× the **measured** 10.3 min bundle render (#75), because that figure was taken on an idle box. Too short is not a slow job, it is a DUPLICATE FILM: BullMQ re-runs a job whose lock lapses. |
| `LONGFORM_MIN_SOURCE_CHARS` | `8000` | unset | yes | Source-corpus floor for the per-candidate source gate. Full text is fetched (fetch-extract-discard, via the videoFullText discipline) in widening tranches until met. **Costs the candidate, never the cycle** — the selector walks the ranked list, and a thin topic stays eligible for later cycles. |
| `LONGFORM_FOOTAGE_RELEVANCE` | `0.45` | unset | yes | Absolute backstop for the footage relevance screen (embedding cosine of candidate title vs topic). A candidate below the **cut** is refused before download; the cut is `max(this, best − margin)`. Calibrated 2026-08-27: real Gemini cosines compress into 0.45–0.65, so the margin does the separating and this is the backstop. 
| `LONGFORM_FOOTAGE_RELEVANCE_MARGIN` | `0.10` | unset | yes | How far below the best-scoring candidate a clip may fall and still be downloaded. The relative half of the relevance cut — what actually separates on-story hits from "Bring Your Lion Cub to Work Day" b-roll in a compressed score range. |
| `PEXELS_API_KEY` | unset | **unset — needs a key** | yes | Enables the Pexels source in footage-search (`platform` provenance tier, approved for unattended use by DrJ 2026-08-27; the media gate refuses Pexels' AIGC bundle host outright). Free self-signup at pexels.com/api. Without it the tier contributes nothing and films draw only on the federal PD sources. |
| `LONGFORM_RETAIN_REJECTED` | `3` | unset | yes | How many QC-rejected film directories to keep for diagnosis. Bounded so a run of failures cannot silently fill the volume. |

**The approval-policy exception.** With `LONGFORM_AUTOPOST_ENABLED=1` this loop
publishes with **no human ack before the publishAt slot** — DrJ's decision,
2026-08-25, scoped to this loop only. See CLAUDE.md. What stands in for the ack
is `longformQcGate.js`; treat changes to it as changes to a publishing control.

## ScoopFeeds Radio (R2)

| Var | Default | Prod | Runtime-flip | Purpose |
|---|---|---|---|---|
| `RADIO_ENABLED` | `false` (anything but literally `"true"`) | unset (**dark**) | yes (read each cycle and each request) | Turns on the radio state builder (`radio/radioState.js`, worker `radio` queue, ~every 5 min) and the two routes `GET /api/radio/state.json` and `GET /radio/screen`. Off: the cycle returns at once and both routes are 404. Turn on only after DrJ has looked at `/radio/screen?broadcast=1&state=/api/radio/state.json` in a dry run. |
| `RADIO_PING_URL` | unset | unset | restart | See the heartbeat table above. |
| `RADIO_FILMS_DIR` | `$SCOOP_PERSISTENT_DATA_DIR/radio/films` | unset | restart | Catalogue root for the radio's ScoopFeeds films (#203, `radio/filmLibrary.js`): one folder per series (`a-eye`, `the-invisible-hand`, `the-record`, `the-body-politic`, `people`, `peace-and-war`, `scoopfeeds-60`), each video with a `<name>.json` sidecar (`title`, `publishedAt`, `durationSec`, and for a Short cut from a long-form film `parentFilm`: the film's library id, e.g. `a-eye/ep03`; set with `import --parent`). **#216:** only Shorts whose `parentFilm` is a published film in the library may air; ScoopFeeds 60 is skipped while `RADIO_ALLOW_SF60` is off, and an unlinked Short (any length) is skipped with the reason. Fill it with `node backend/src/radio/filmCli.mjs import` (links the published file, measures the duration with ffprobe); `plan` prints a day's rotation; `rehearse --out` renders one film + two Shorts through the playout's encode settings to a file (`--selftest` measures A/V sync on synthetic markers). Videos without a usable sidecar, or with a future `publishedAt`, are skipped and listed. Nothing in the live playout reads it yet (that wiring rides on PR #168). |
| `FFMPEG_PATH` / `FFPROBE_PATH` | `ffmpeg` / `ffprobe` on PATH | unset | per run | Binaries used by `radio/filmCli.mjs` (import measures durations with ffprobe; rehearse encodes with ffmpeg). |
| `RADIO_PLAYOUT_ENABLED` | `false` (anything but literally `"true"`) | unset (**dark**) | restart | One of TWO gates on the playout's RTMP output (`radio/playout/`, run by hand with `node backend/src/radio/playout/cli.js`). Nothing in the app imports the playout; with `--out <file>` it only writes a file and ignores this var. R3 ships the file path only: do not set this until DrJ has watched a test render and the machine question in the PR is settled. |
| `RADIO_STREAM_KEY` | unset | unset (**never commit; never log**) | restart | The YouTube stream key, the SECOND gate. RTMP starts only when this is non-empty AND `RADIO_PLAYOUT_ENABLED=true`; the playout redacts it from every log line. |
| `RADIO_PROGRAMME_AV_DELAY_MS` | `300` (0–5000; anything else is 300) | unset (Mac Mini playout host, not the VPS) | restart | Programme mode only (`cli.js --programme`): how many ms the produced programme audio is held back so it meets the captured picture, which reaches the encoder later than the feeder's sound. Measure it on the host from an ident in a rehearsal recording (picture vs ping) and set it in `~/.scoopfeeds-radio.env`. |
| `RADIO_PLAYOUT_QUALITY` | 1080p30 at 4.5 Mbps (anything but literally `720p`); unset on a live RTMP run, `RADIO_AUTO_QUALITY` may set `720p` for that run | unset (Mac Mini playout host) | restart | `720p` drops the playout's output to 1280×720 at 2.5 Mbps for a weak uplink; the page is still captured at 1920×1080 and scaled. Needs a sustained upload of about 5 Mbps, against about 9 Mbps for the 1080p default. |
| `RADIO_X_ENABLED` | `false` (anything but literally `"true"`, case-insensitive) | unset (**dark**; Mac Mini playout host, not the VPS) | restart | #207: adds X as a second live output beside YouTube (now an X Live Studio source; Media Studio Producer was replaced on 1 Jul 2026). X Live Studio caps one livestream at 24 h, so the X output has `maxDurationSec: 86400` and the fan-out restarts its relay at a segment boundary before the cap (#220); a new X livestream then has to be created by hand in Live Studio as far as X documents it (unverified until the Mac rehearsal; `docs/radio/autonomous-newsroom.md`, X section). Needs `RADIO_X_STREAM_KEY` and `RADIO_X_RTMP_URL` too, and YouTube's two gates still apply (X alone never opens the RTMP path). On with both set: the encoder writes FLV to stdout and `radio/live/fanout.js` relays it to each destination with its own process, timeout and reconnect, so a dead X link never touches YouTube and the other way round. On but misconfigured: X is skipped with a logged reason and YouTube runs exactly as before. Unset: the encoder's ffmpeg arguments are byte-identical to the single-output path (`destinations.test.js`). Destinations are data in `radio/live/destinations.js`; Facebook/Twitch are deferred (DrJ, 22 Oct). |
| `RADIO_X_STREAM_KEY` | unset | unset (**never commit; never log**) | restart | The X stream key of the Live Studio source (Live Studio > Manage Sources; before 1 Jul 2026, Media Studio > Producer). Redacted from every log line and from `outputs.json` like `RADIO_STREAM_KEY` (redaction covers every key in `destinations.js`, enabled or not). |
| `RADIO_X_RTMP_URL` | unset | unset (Mac Mini) | restart | The X ingest URL shown beside the key on the Live Studio source (e.g. `rtmps://<region>.pscp.tv:443/x`). Must start `rtmp://` or `rtmps://`; anything else skips X with a reason. The key is appended as the last path segment. |
| `RADIO_GRID_ENABLED` | off (anything but literally `1`) | unset (**dark**; Mac mini, read by `produce.mjs`) | next run | #200: build each produced hour from the channel grid (`radio/programme/grid.js`, `docs/radio/channel-grid.md`) instead of the fixed running order: a 90 s Crypto segment (CoinGecko rows via `/api/market`) in every hour, the overnight repeats included with a Crypto written fresh at the repeat's air time (#283), plus Bitcoin, Ether and the top crypto mover on the right rail's markets block, weather on even New York hours only, Markets Now and the Business desk titled by the exchanges in session, and the feature only in its fixed 9 pm ET slot (a feature passed for another hour is held back and logged). Same as `produce.mjs --grid`. Off: every hour is byte-for-byte the old clock and the fact pack has no crypto rows. Changing the running order of auto-aired hours is outside the #193 standing approval, so turning this on for auto-air is DrJ's call. | **Web too (#261):** `GET /api/radio/now.json` reads the same literal-`1` check on the VPS web process to label the scheduled hours; unset there → `now`/`next` are `null` and the site shows no schedule lines.
| `RADIO_CLOCK_V15` | off (anything but literally `1`) | unset (**dark**; Mac mini, read by `produce.mjs`) | next produced hour | #285 (DrJ's rehearsal notes, #281 note 1): the v1.5 clock (`radio/programme/clock.js` ORDER_V15, `docs/radio/channel-grid.md` "The v1.5 clock"). The Hour reads 7 stories (world, business, sport), each the headline plus 3-4 sentences; a 3-minute Sport slot after it (no sport stories: its time goes to The Hour); the half-hour reads only stories The Hour did not read (fewer than 3: "No major changes since the top of the hour."); music blocks of 90 s at most (270 s an hour, 330 s with no Short, 180 s in a grid hour, down from ~19 min); music shows "Coming up" with a countdown instead of headline cards; "Science, Tech and AI" desk with the science tab; the Midterms/counting desk takes the US desk's slot. A partial run (`--from`: refresh, repeat splice) keeps the clock the hour was built with (`programme.json` `clock`). Off: every hour is byte-for-byte today's clock and fact pack. Changing the running order of auto-aired hours: DrJ eyeballs one produced hour, then turns it on (#285). |
| `RADIO_LONGREAD_ENABLED` | off (anything but literally `1`) | unset (**dark**; Mac mini, read by `produce.mjs`) | next produced hour | #304: **The Long Read** (`radio/longread/`, `docs/radio/long-read.md`). In a long-read hour of the v1.5 clock (needs `RADIO_CLOCK_V15=1`), The News, Compared #2 and the music block after it (48:00-55:30, 450 s) become one ~7-minute piece ScoopFeeds wrote earlier from one major story's coverage (`longread/cli.mjs make`): the newest approved piece under 36 h old and aired in fewer than 3 hours, re-checked with the hour's `checkSegments()`, read by one presenter. No such piece, a feature hour, the election night special or a repeat splice: the hour is unchanged and the log says why. Off: every hour is byte-for-byte what it was. A new format on auto-aired hours: DrJ-directed (#281, #304). |
| `RADIO_LONGREAD_REVIEW` | on (anything but literally `0`) | unset (**on**; Mac mini) | next `cli.mjs make` / produced hour | #304: on, a piece that passes the checks is saved as a `draft` and airs only after `node src/radio/longread/cli.mjs approve <id>`; `0`, it is `ready` and may air at once. DrJ: on for at least the first two weeks. |
| `RADIO_LONGREAD_HOURS_ET` | `7,12,20` | unset (Mac mini) | next produced hour | #304: the New York hours (0-23, comma-separated) whose produced hour carries the Long Read. Anything unreadable falls back to the default. |
| `RADIO_LONGREAD_DIR` | `<RADIO_BASE_DIR or ~/scoopfeeds-radio>/longreads` | unset (Mac mini) | next run | #304: where pieces (`<date>-<slug>/longread.json`, `pack.json`) are kept. |
| `RADIO_STREAM_WATCH_ENABLED` | `false` (anything but literally `"true"`, case-insensitive) | unset (**dark**; Mac Mini playout host, not the VPS) | restart | #196: the playout asks YouTube's Live API once a minute whether the stream is arriving (`radio/live/streamWatch.js`). No data for 2 min while the encoder runs: restart the YouTube output only (its relay when X is on; the unit otherwise). 24/7 radio only: no broadcast bound to the stream (the last one ended) creates and binds a new one, at most once per 10 min. Alerts (Mac notification + `RADIO_ALERT_EMAIL`) only when a restart has not recovered in 5 min. Needs the `RADIO_YT_*` credentials; without them it logs that it is not watching. A failed API call is skipped, never read as "no data". #208: a created broadcast's title goes through `factualTitle` and its description carries the 24/7 library's music credits (`RADIO_MUSIC_CREDITS_URL` link when set); if the credits cannot be complete it creates nothing and alerts once. While `PAUSE` exists under `RADIO_BASE_DIR` it does nothing (no restart, no broadcast). It creates **public** broadcasts on its own, so switching it on is DrJ's call (stop list). |
| `RADIO_STREAM_WATCH_TITLE` / `RADIO_STREAM_WATCH_DESCRIPTION` / `RADIO_STREAM_WATCH_PRIVACY` | "ScoopFeeds Radio LIVE · World news, compared · 24/7" / the 24/7 description used by `broadcastText.mjs` / `public` | unset | restart | Title, description body and privacy of a broadcast the stream watch creates for the 24/7 radio after the previous one ended. A title that fails `factualTitle` is replaced by the default; the music credits are always appended (#208). |
| `RADIO_AUTO_QUALITY` | on (anything but literally `off`, case-insensitive) | unset (**runs on the code default, on**; Mac Mini) | restart | #196: at the start of a live RTMP run (not `--out`, not `--segments-dir`) the playout measures the upload once with macOS `networkQuality` and uses 720p for that run when it is below 6 Mbps per live output (`radio/live/autoQuality.js`). A hand-set `RADIO_PLAYOUT_QUALITY` always wins and nothing is measured; not macOS, tool missing or a timeout = UNMEASURED, stays 1080p. `off` skips the measurement. |
| `RADIO_AUTOAIR_ENABLED` | off (anything but literally `1`) | unset (Mac Mini; the VPS never runs it) | next run | The gate on the unattended programme hour (`programme/autoair.mjs`, fired by `com.scoopfeeds.radio.autoair`). Off: each timed run is a **rehearsal** (produce + air check, nothing public). `1`: the run creates the YouTube broadcast, pauses the 24/7 radio and airs the hour. The playout's own RTMP gates (`RADIO_PLAYOUT_ENABLED=true` + `RADIO_STREAM_KEY`) still apply. `touch ~/scoopfeeds-radio/PAUSE` skips every run until the file is removed. Scope of the standing approval: `docs/radio/autonomous-newsroom.md`. |
| `RADIO_YT_CLIENT_ID` / `RADIO_YT_CLIENT_SECRET` / `RADIO_YT_REFRESH_TOKEN` | fall back to `YOUTUBE_CLIENT_ID` / `_SECRET` / `_REFRESH_TOKEN`; none set = no API, go live by hand in Studio | unset (Mac Mini, `~/.scoopfeeds-radio.env`, mode 600) | next run | OAuth for the auto-air run's YouTube Live calls (create broadcast, bind, thumbnail, transition). Needs the `youtube.force-ssl` scope; `scripts/youtube-auth.mjs` requests it. A token without it fails the setup step with `YouTubeLiveScopeError` before anything is created. |
| `RADIO_YT_STREAM_ID` | unset: the channel's only reusable stream | unset | next run | Which live stream (stream key) the broadcast is bound to, by id. Needed only when the channel has more than one reusable stream; the error lists their ids and titles. The key itself is never read. |
| `RADIO_MUSIC_CREDITS_URL` | unset: every credit is listed in full, and if that does not fit the copy is refused | unset (**dark**; Mac Mini playout host) | next run | #208: the public full music credits page (`https://scoopfeeds.com/radio/music-credits`, generated by `radio/safety/broadcastText.mjs --site-page`). When set, the 24/7 description and X text carry a "Music credits: <link>" line instead of the list, and per-hour descriptions add it after the aired tracks' credits. A credit is never cut. Set it only after the page is deployed. |
| `RADIO_AUTOAIR_FILM` / `RADIO_AUTOAIR_FEATURE` / `RADIO_AUTOAIR_FEATURE_TITLE` | unset: no film / no feature (music fills) | unset | next run | A file, or a folder, for the film and feature slots of auto-aired hours. Since #208 a video airs only when **cleared**: a `no-issues` copyright record under 30 days old in that folder's `clearance.json` AND a clean YouTube status at air time (`safety/filmClearance.js`, `docs/radio/safety.md`). Unchecked or unreadable = excluded. The feature takes the newest cleared video; a title with "BREAKING", clickbait or `!` is dropped. **The film slot (#216)** additionally takes only an eligible Short from the film library (`RADIO_FILMS_DIR`): the given file, or the newest eligible one in the folder, which must then also be cleared. Anything else (ScoopFeeds 60, an unlinked clip, a file not in the library, an uncleared Short) leaves the slot to headlines and music and the reason goes in `autoair.log` and `status.json`. The slot is never titled "ScoopFeeds 60". |
| `RADIO_ALLOW_SF60` | off (only literally `1` lifts it) | unset | next run | **Kill switch, #216 (DrJ, 23 Oct 2026).** While off, nothing from the `scoopfeeds-60` series airs, in the film rotation's breaks or the hourly film slot. Lifting it is DrJ's call; do not set it otherwise. It lifts only the ScoopFeeds 60 block: Shorts with no `parentFilm` link stay skipped. |
| `RADIO_AUTOAIR_THUMBNAIL` / `RADIO_AUTOAIR_TITLE` / `RADIO_AUTOAIR_PRIVACY` | `~/scoopfeeds-radio/scoopfeeds-radio-live-thumbnail.jpg` / "ScoopFeeds Radio LIVE · The news, compared · <date>" / `public` | unset | next run | The broadcast's thumbnail, title and privacy. `unlisted` is useful for a first live test. |
| `RADIO_AUTOAIR_PAUSE_AGENTS` | unset (nothing else paused) | unset | next run | Comma-separated launchd labels of other Mac agents to pause for the hour and restart after (e.g. `ai.synapse.backend`, which loaded the CPU on 13 Oct). |
| `RADIO_ALERT_EMAIL` | unset: alerts go to the log and a macOS notification only | unset | next run | Where auto-air alerts (producer/air-check failure, YouTube setup failure, did-not-go-live, unhealthy stream, early stop), the "LIVE" notice, and the playout's stream-watch alert (a restart not recovered in 5 min, #196) are emailed. Needs `SMTP_*` in the same env file. |
| `RADIO_ALERT_EMAIL` | unset: alerts go to the log and a macOS notification only | unset | next run | Where auto-air alerts (producer/air-check failure, YouTube setup failure, did-not-go-live, unhealthy stream, early stop) and the "LIVE" notice are emailed. Needs `SMTP_*` in the same env file. |
| `RADIO_ROLLING_ENABLED` | off (anything but literally `1`) | unset (Mac Mini; the VPS never runs it) | restart | The second gate on **ScoopFeeds Radio 24/7** (`programme/rolling.mjs`, #195, kept alive by `com.scoopfeeds.radio.rolling`). The loop streams only when this AND `RADIO_AUTOAIR_ENABLED` are both literally `1`; otherwise every hour is a rehearsal played to `~/scoopfeeds-radio/rehearsal-seg/<hour>-<kind>/`. The playout's own RTMP gates still apply. Turning it on is DrJ's call (a new airing path: the auto-air exception names `autoair.mjs` only). `PAUSE` takes the stream off air within 30 s (#208): playout stopped, broadcast completed, loop exits and holds until PAUSE is removed by hand. With both flags on but credits that cannot be published complete (no `RADIO_MUSIC_CREDITS_URL` and the full list over 5000 characters), the loop alerts and stays in rehearsal. |
| `RADIO_WRITER_DAILY_MAX` | `96` Claude writer calls per UTC day (a number ≥ 1; anything else is 96) | unset | restart | The 24/7 loop's cost guard. Sized for full production: 18 produced hours + up to 18 :30 refreshes + 6 overnight tops = 42 calls, with room for one retry each. At the cap, produced hours become overnight-style repeats with a headline-reader top of the hour (no Claude) and refreshes stop, until the next UTC day. Counts: `~/scoopfeeds-radio/writer-calls/<date>.json` and each hour's `status.json`. |
| `RADIO_WRITER_COOLDOWN_MIN` | `60` | unset | restart | After a writer reply that reads as a usage or rate limit, the 24/7 loop stops calling Claude for this many minutes (same fallback as the daily cap). |
| `RADIO_ROLLING_ROLL_ET` | `4,16` | unset | restart | New York hours at whose hand-over the continuous YouTube broadcast rolls over (YouTube stops archiving a stream after 12 h). A broadcast rolls at one of these once it is 6 h old, and at any hand-over that the next hour would push past 12 h. |
| `RADIO_ROLLING_TITLE` | "ScoopFeeds Radio LIVE 24/7 · The news, compared" | unset | restart | Title of the 24/7 broadcast. Privacy follows `RADIO_AUTOAIR_PRIVACY`. |
| `RADIO_ROLLING_FILM` | falls back to `RADIO_AUTOAIR_FILM`; unset = music fills the film slot | unset | next hour | A file, or a folder, for the ScoopFeeds 60 slot of 24/7 hours. #208: only a film that `pickClearedFilm()` clears (a `clearance.json` record of "no-issues" under 30 days old, and a clean YouTube status now) is used: the newest cleared one in a folder. None cleared: music fills the slot. The 24/7 loop schedules no features (#203 does). |
| `RADIO_ROLLING_KEEP_HOURS` / `RADIO_ROLLING_REHEARSAL_KEEP` | `26` (minimum 19) / `8` | unset | restart | Disk: hour folders under `~/scoopfeeds-radio/air/` older than this many hours (by the hour in their name) are deleted, hourly; so are all but the newest N rehearsal recordings. A produced hour is ~0.8 GB. |
| `RADIO_ALERT_CMD` | unset (the Mac wrapper sets it to `playout/deploy/macos/notify-macos.sh`) | set by `run-rolling.sh` | restart | A command run with the alert text as its one argument, for the 24/7 loop's alerts (2 failed hours in a row, YouTube setup). |
| `RADIO_ALERT_PUSH_URL` | unset: no phone push | unset (Mac Mini, `~/.scoopfeeds-radio.env`) | next run | #208: a private ntfy topic URL (e.g. `https://ntfy.sh/<unguessable-topic>`). The channel-standing watchdog (`safety/standingWatch.mjs`, every 10 min) POSTs its PAUSE alert there as plain text, alongside the macOS notification and `RADIO_ALERT_EMAIL`. Treat the topic name as a secret: anyone who knows it can read the alerts. |
| `RADIO_LIVE_ENABLED` | `false` (anything but literally `"true"`) | unset (**dark**; Mac mini playout env, `~/.scoopfeeds-radio.env`). **Must stay off until #218's pre-air and live-delay content-safety gate has landed**, then until the Mac rehearsal passes and DrJ says so | restart | #202 live events desk in the playout (`radio/live/`). On: every 5 s the playout checks the events calendar and, at an event's start, carries that **official, allow-listed** feed (`radio/live/officialFeeds.js`) framed in the Signal layout with `LIVE · <publisher>`, then returns to the grid at the event's end or after 30 s without media. Off: nothing in `radio/live/` runs. A feed not on the allow-list cannot air with or without this flag. Rehearsal without it: `cli.js --segments-dir DIR --live-now <feed id> --live-url <url>` (refused with RTMP). |
| `RADIO_STREAM_MONETISED` | off (unset, `""`, `0`, `false`, `no`, `off`; **anything else counts as on — fails closed**) | unset (**off**: DrJ, 23 Oct 2026, the radio stream carries no ads and is not monetised) | yes (read at each `assertCanAir`) | #217 guard in `radio/live/officialFeeds.js`. On: `assertCanAir()` refuses every allow-list entry marked `nonCommercialOnly` (today `us-dod-dvids`, `eu-commission`, `nato`, `esa`), because their terms forbid commercial or advertising use. Turn it on **before** the channel or stream is monetised, so those feeds go dark until permission is obtained instead of quietly breaching their terms. |
| `RADIO_LIVE_EVENTS_FILE` | `backend/src/radio/live/events.manual.json` (empty list) | unset | yes (re-read every minute) | The manual events file DrJ edits: `[{ "feed": "<allow-list id>", "url", "title", "start": ISO, "end"?: ISO, "maxMinutes"?: n }]`. Entries that fail the allow-list are logged and ignored. Publisher-announced YouTube streams are listed (`node backend/src/radio/live/cli.js calendar --fetch`) but air only if copied here, or if the feed's entry says `schedule: "auto"`. |
| `RADIO_LIVE_LOG_DIR` | `~/.scoopfeeds-radio/live-log` | unset | restart | One JSONL file per UTC day: every live carry (`live-start` / `live-end` with reason and seconds), every refusal (`live-skip`) and every social clip played (`clip`: URL, handle, platform, duration). `node backend/src/radio/live/cli.js audit` summarises it and fails if any clip is over 30 s or incomplete. |
| `RADIO_GROUP_MODE` | `auto` (anything other than literally `cosine` or `jaccard` — case-insensitive — is `auto`) | unset (**runs on the code default, `auto`**) | yes (read at the start of every build) | How the radio state builder groups articles into stories (`radio/radioRank.js`). `auto`: embedding cosine ≥ 0.82 when ≥ 80% of that build's candidates have a stored article vector (articles without one fall back to title Jaccard ≥ 0.5), plain Jaccard for everyone below 80%. `cosine`: always cosine where both articles have a vector. `jaccard`: title Jaccard only (the pre-12-Oct behaviour; the rollback). The entity rule (≥ 60% shared named entities / key nouns) applies in every mode unless `RADIO_ENTITY_RULE=off`. The mode and the measured coverage are logged in the `📻 radio state` line and returned in the cycle stats (`groupMode`, `groupSetting`, `coverage`, `embedded`). |
| `RADIO_ELECTION_DESK` | off (anything but literally `1`) | unset (Mac Mini; **must be set to `1` in `~/.scoopfeeds-radio.env` for the desk to air from 26 Oct**) | next produced hour | The Midterms desk in produced hours (#197, `programme/electionDesk.js`): 180 s at 14:00 (the first half of music-1), in hours from 26 Oct 00:00 to 6 Nov 24:00 New York, plus the "what's on the ballot" rotation until 6 pm New York on 3 Nov. Its facts come from `programme/electionPack.js` (attributed projections from tracked articles of the last 6 hours; ScoopFeeds never calls a race) and the election board shows only when at least one attributed item exists. The election rules in `checks.js` apply to every produced hour whether or not this is set. |
| `RADIO_ELECTION_NIGHT` | off (anything but literally `1`) | unset (Mac Mini; **dark**. Setting it to `1` in `~/.scoopfeeds-radio.env` before 3 Nov is DrJ's go / no-go, step D7 in #209) | restart of `rolling.mjs` | **Election night** (#198, `programme/electionNight.js`). The rolling loop switches by the clock to the election night special, Tue 3 Nov 18:00 ET to Wed 4 Nov 03:00 ET (23:00 to 08:00 UTC): its own hour (round-up at the top, "The News, Compared" on the biggest race, race-by-race blocks, short music beds), a results update every 15 minutes re-produced from a fresh election pack 6 min before it airs (`programme/update.mjs`; one that fails its checks or misses its window is skipped and its placeholder, the poll closings and "counting continues", airs), and poll closings called out by state at their times (`election/races2026.js` `LAST_POLLS_CLOSE_ET`). After it, to the end of Fri 6 Nov (New York), produced hours carry a "Counting continues" desk on the uncalled races in place of the Midterms desk, and 03:00 to 06:00 ET on 4 Nov is produced rather than repeated. ScoopFeeds never calls a race: the checks of `RADIO_ELECTION_DESK` apply to every line. The dress rehearsal (`rolling.mjs --election-rehearsal`) runs without the flag. Turning it on airs new formats automatically: DrJ's call. See `docs/radio/election-night.md`. |
| `RADIO_LISTENBACK_BLOCKS` | off (anything but literally `1`) | unset | next air check (the rolling process reads it; restart it to change) | 1 Nov 2026 (DrJ): the listen-back's sound findings (dead air, clipping, speech close to the bed, unmeasured sound) are written to every hour's READY line as `notes` and **no longer refuse the hour**. An 8 s quiet patch in a music bed had taken every hour of news off air for 15 hours. Facts, safety, Rule 0 and the content rules still refuse. `1`: the listen-back refuses again, as from #273 to 1 Nov. |
| `RADIO_HOT_SENATE` | `NC,ME,GA,MI,OH,TX` (`HOT_SENATE_DEFAULT`) | unset | next produced hour | The six Senate races on the election-night results board's "Hot races" cards and the "races to watch" list before results (1 Nov, `programme/electionDesk.js` `hotSenate`). Comma-separated state codes; unknown codes are ignored; six at most (the 26 px floor). An editorial pick, not a forecast: a card turns a party's colour only when a named organisation projects the race. |
| `RADIO_DUO` | off (anything but literally `1`) | unset (Mac Mini; **dark** until DrJ has listened to the pair and switches it on) | next run of `produce.mjs` / `update.mjs` / `bulletin.mjs` | **Two presenters** (#284, `programme/presenters.js`). After the checks, every line is cast: each segment opens with the lead (A), stories alternate A, B, A…, one mechanical handover ("Over to you, <B>.") at most once per segment, the sign-off names both, and the programme screen shows the presenter's name tag while that voice speaks (no faces). Names are in `programme/presenters.json`. Also applies to the election night special (#198) and its 15-minute updates. Off: no line is cast and every line is voiced with `VIDEO_TTS_KOKORO_VOICE`, exactly as before. Refuses to run with the same voice twice. |
| `RADIO_VOICE_A` | `am_michael` | unset (Mac Mini) | next run | #284: the lead presenter's Kokoro voice (male), read only when `RADIO_DUO=1`. Default is DrJ's pick by ear, 2026-10-29 (#290); `programme/presenterSamples.mjs` makes samples to re-pick. The single-voice radio keeps `VIDEO_TTS_KOKORO_VOICE`. |
| `RADIO_VOICE_B` | `af_heart` | unset (Mac Mini) | next run | #284: the second presenter's Kokoro voice (female), read only when `RADIO_DUO=1`. Default is DrJ's pick by ear, 2026-10-29 (#290). |
| `RADIO_DEVELOPING_ENABLED` | off. VPS: anything but `1`/`true`. Mac: anything but literally `1` | unset (**dark** on both) | VPS: each radio cycle and each request; Mac: restart of `rolling.mjs` | **Developing stories** (#201). On the VPS: the radio cycle (~5 min, needs `RADIO_ENABLED` too) also writes `radio/developing.json` (`radio/developing.js`: events new or surging in the event graph, Rule 0 applied, machine events only with articles) and `GET /api/radio/developing.json` answers. On the Mac: the rolling loop's developing desk (`programme/developingDesk.js`) reads it every 2 min and splices a "Developing" bulletin (`programme/bulletin.mjs`, BREAKING banner, confirmed vs unconfirmed) into the hour on air at the next segment boundary within 15 min of detection; never two interruptions inside 20 min; a sensitive story gets no bed and no sting; an aired story that keeps growing leads the next hours' headlines (`produce.mjs --developing`). `rolling.mjs --developing-file FILE` runs the desk on a local list (a rehearsal) without the flag. Turning it on airs a new segment format automatically: DrJ's call (the auto-air exception does not cover new formats). See `docs/radio/developing.md`. |
| `RADIO_DEV_WINDOW_MIN` / `RADIO_DEV_MIN_ARTICLES` / `RADIO_DEV_MIN_OUTLETS` / `RADIO_DEV_BASELINE_H` / `RADIO_DEV_GROWTH` | `30` / `4` / `3` / `6` / `3` (**UNVERIFIED**: to be set by the GROUND replay, `docs/radio/developing.md`) | unset | each radio cycle (VPS) | When an event FIRES (#201, `radio/developing.js`): in the last `WINDOW_MIN` minutes at least `MIN_ARTICLES` Rule-0-clean articles from at least `MIN_OUTLETS` distinct outlets, and at least `GROWTH` times the event's own rate over the `BASELINE_H` hours before. Junk values fall back to the default. |
| `RADIO_DEV_FOLLOW_MIN` / `RADIO_DEV_FOLLOW_ARTICLES` | `60` / `2` | unset | each radio cycle (VPS) | An aired developing story stays in the next hours' headlines while it gained at least `FOLLOW_ARTICLES` articles in the last `FOLLOW_MIN` minutes (#201). |
| `RADIO_ENTITY_RULE` | on (anything other than literally `off` — case-insensitive — is on) | unset (**runs on the code default, on**) | yes (read on every grouping pass and duplicate check) | Off switch for the radio's entity rule (`radio/radioRank.js`): two titles sharing ≥ 60% of the smaller one's key terms (≥ 3, incl. one capitalised name) count as the same story. It is the loosest same-story test and can merge two different stories about the same people. `off` removes it from both grouping and the on-air duplicate check, leaving embedding cosine / title Jaccard; independent of `RADIO_GROUP_MODE`. Rollback for a bad merge on live data: add `RADIO_ENTITY_RULE=off` to `backend/.env`, then `up -d`. |
| `RADIO_FOOTAGE_INTAKE_ENABLED` | off (anything but literally `1`) | unset (**dark**; stop-list item 4, DrJ switches it on) | yes (read on every request) | #219 "Send us your video": `/api/footage/status`, `POST /api/footage`, `PUT /api/footage/:id/file` and the `/send-video` page. Off: the two writes are 404 and status answers `{open:false}`, so the page shows only "not open yet". Nothing received can air without verification, DrJ's content gate (#218) and an approval tap on the Mac. See `docs/radio/public-footage.md`. |
| `RADIO_FOOTAGE_DIR` | `$SCOOP_PERSISTENT_DATA_DIR/footage-intake`, else `~/scoopfeeds-radio/footage-intake` | unset | restart | Where submissions are stored, one folder each: `submission.json` (licence acceptance, checks, approval, history), `original.*` (as uploaded), `air.mp4` (credited, at most 30 s) and its `.safety.json` / `.credit.json`. Must sit outside the deploy directory on the VPS. |
| `RADIO_FOOTAGE_APPROVERS` | `DrJ` | unset | next run | Comma-separated names who may verify, approve or reject public footage with `footageCli.mjs` (#219). Matching ignores case. |
| `RADIO_INSERT_QUEUE_DIR` | `~/scoopfeeds-radio/insert-queue` | unset (Mac Mini) | next run | The breaking-news insert queue (#219, `radio/footage/insertQueue.js`) that social clips and approved public footage enter; #201 reads it at segment boundaries. |
| `RADIO_CREDIT_FONT` | unset: ffmpeg's fontconfig default | unset (Mac Mini) | next run | A font file for the credit burned into every frame of an air copy (`radio/footage/credit.js`). |
| `RADIO_ELECTION_MAP_ENABLED` | `false` (anything but literally `"true"`) | unset (**dark**) | yes (read each request) | Election map (#204, `radio/election/`). Turns on `GET /api/radio/election-map.json` and `GET /radio/election-map?view=senate\|governor` (both also need `RADIO_ENABLED=true`; 404 otherwise, 503 before the first `cli.js build`). The map colours a state only from an attributed projection; civicAPI numbers are shown, never coloured. |
| `RADIO_PUBLIC_WATCH_URL` | unset → `watchUrl: null` (only an `http(s)` URL is accepted) | unset | yes (read each request) | #261: the public URL readers use to watch ScoopFeeds Radio (e.g. the channel's `/live` page, or a `watch?v=` / `/live/ID` / `/channel/UC…/live` URL, which also have an embed form; a `@handle/live` URL is linked out, not embedded). Served as `watchUrl` by `GET /api/radio/now.json`; unset hides every Listen control that would use it (the Today Radio card falls back to `/live-tv`, the mini-player does not render). Not a secret. Never derived from `RADIO_YT_STREAM_ID` (the ingest stream). |
| `RADIO_ELECTION_COUNTS` | on (anything other than literally `off` — case-insensitive — is on) | unset (**code default, on**) | yes (read on every civicAPI fetch) | Off switch for every civicAPI vote count on the election map (`radio/election/civicApi.js`). `off` = not even fetched; the map shows projections only. Counts are already held before a race's polls close and when the total exceeds registered voters. |
| `RADIO_ELECTION_COUNTS_BLOCK` | empty | unset | yes (read on every civicAPI fetch) | Comma-separated state codes (`PA,AK`) whose civicAPI counts are dropped from the map, for a state whose numbers look wrong on the night. |
