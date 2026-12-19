# Crawler Architecture

## Overview

Campaigns now have a **discovery mode**:

- `apify` — the existing path (Apify actors → ingest). Unchanged; default for all existing campaigns.
- `search_capture` — Google result pages captured with the Chrome extension, then each business's
  website is crawled by our own crawler.

Both modes feed the same `leads` table, so qualification, AI email generation and sending are shared
and unchanged.

```
Chrome (person searches Google)
   │  extension: page HTML + URL
   ▼
POST /api/discovery/captures ──► serpParser ──► candidates ──► leads (scrape_status PENDING)
                                      │                 │          + business_sources
                                      │                 └────────► advertising_evidence
                                      ▼
                              website-crawl queue ──► crawlLead ──► website_crawls
                                                         │          business_contacts
                                                         ▼
                                              lead email/phone/social filled
                                                         │
Start ► ENRICHING ── all crawls done ──► QUALIFYING ► GENERATING_EMAILS ► SENDING ► COMPLETED
                                         (existing pipeline, unchanged)
```

## Components

| Path (`apps/api/src`) | Responsibility |
|---|---|
| `modules/discovery/search/serpParser.ts` | Parse a Google results page: organic vs sponsored, CAPTCHA detection, redirect-link unwrapping |
| `modules/discovery/search/candidates.ts` | Turn parsed results into lead candidates; skip directories and repeated domains |
| `modules/discovery/search/directories.ts` | Directory / marketplace / social domains that are never leads |
| `modules/discovery/search/captureIngest.ts` | Validate campaign, dedupe the capture, upsert leads, record sources and ad evidence, enqueue crawls |
| `modules/discovery/crawler/robots.ts` | robots.txt parsing and checks (RFC 9309) |
| `modules/discovery/crawler/links.ts` | URL normalization, page classification and priority, sitemap parsing |
| `modules/discovery/crawler/fetcher.ts` | HTTP fetch with timeout, HTML-only, streamed size cap |
| `modules/discovery/crawler/browser.ts` | Shared Playwright browser, max 2 pages, fallback only |
| `modules/discovery/crawler/websiteCrawler.ts` | Crawl one site; DB-free, I/O injected for tests |
| `modules/discovery/crawler/crawlLead.ts` | Domain lock, persistence, lead update, events |
| `modules/discovery/crawler/leadMerge.ts` | Merge policy: fill blanks only; replace a search-derived name |
| `modules/discovery/extraction/*` | Emails (mailto, text, Cloudflare `data-cfemail`, `[at]/[dot]`), phones (libphonenumber → E.164), social profiles, schema.org JSON-LD and meta tags |
| `workers/websiteCrawlWorker.ts` | `website-crawl` queue consumer |
| `routes/discovery.ts` | API (see `CRAWLER_API.md`) |
| `apps/extension` | Chrome MV3 extension (popup) |

## Orchestration

`queues/orchestrator.ts` branches on `discoveryMode`:

- **Start** from DRAFT → `ENRICHING` (Apify campaigns still go to `SCRAPING`).
- `enqueueCurrentStage` in `ENRICHING` enqueues a crawl job (`jobId crawl-<leadId>`) for every lead in
  the current run with `scrape_status = PENDING`, then advances if none are pending. It is idempotent,
  so it also serves resume and worker-restart recovery.
- `maybeAdvanceCampaign`: `ENRICHING` → `QUALIFYING` once no lead is `PENDING`.
- **Re-run** of a search-capture campaign creates a new run in `DRAFT` (capture again, then Start).
- Pause: the crawl worker uses the shared `deferIfPaused` guard. Stopped (FAILED) campaigns skip crawls.
- Captures are accepted while the campaign is `DRAFT`, `ENRICHING` or `PAUSED`; crawling starts
  immediately on capture.

## Failure handling

- A provider (capture) failure only affects that request; nothing else is touched.
- Crawl jobs: 3 attempts, exponential backoff. After the last attempt the lead is marked
  `scrape_status FAILED`, `failure_stage SCRAPING_FAILED`, with an event — never dropped — and the
  campaign can still advance.
- Domain busy (another crawl of the same domain): the job is re-queued after 20s, not counted as a failure.
- Crawl outcomes `BLOCKED_BY_ROBOTS` / `FAILED` set `scrape_status FAILED` and `last_error`; the lead
  still reaches qualification, which disqualifies it if it has no email.

## Deduplication

- Within a page: one candidate per domain (sponsored first, so the ad evidence is kept).
- Across captures: `leads (campaign_id, domain)` unique index; a losing concurrent insert falls back to
  a select, and the new source is appended to `lead_sources`.
- Every observation is kept in `business_sources` (CREATED / MERGED / SKIPPED with reason).
- Matching is by normalized domain only. Phone, email and social matching across different domains
  is not implemented (see roadmap).

## Send safety

`TEST_MODE=true` (env) or `campaign.test_mode` routes sends to a simulation: lead `SENT` with
`is_test_send = true`, `TEST_SEND` email event, no provider call. Simulated sends don't block later real
sends in duplicate-send protection.

---

## Additions (2026-12-17 hardening)

### Authentication

| Caller | Credential | Reaches |
|---|---|---|
| Dashboard | Session cookie (`POST /auth/login`) | All `/api/*` admin routes |
| Server-to-server | Master `ADMIN_API_TOKEN` (constant-time compare) | All `/api/*` admin routes — **not** `/api/ext/*` |
| Chrome extension | Extension token `lgx_…` (`lib/extensionTokens.ts`, `middleware/extensionAuth.ts`) | Only `/api/ext/whoami`, `/api/ext/campaigns`, `/api/ext/captures`, each gated by a scope |

Extension tokens: 256-bit random, only the SHA-256 hash stored, prefix kept for display, scopes
(`discovery:capture`, `discovery:campaigns:read`), expiry 1–365 days (default 90), revocation, and
rotation (new token, old one revoked with `replaced_by_id`). `requireAuth` never accepts them.
Per-token Redis fixed-window rate limits (`middleware/rateLimit.ts`); if Redis is down the limiter
answers 503 rather than letting requests through. pino redacts `authorization`, cookies, `token`,
`tokenHash`, `apiKey`, `password` and `x-api-key` wherever they appear in logged objects.

`src/app.ts` builds the Express app (used by tests); `src/server.ts` only listens.

### SERP parsing

`serpParser.ts` returns `organic`, `sponsored` and `local`. Sponsored status is `VERIFIED` (label
inside the unit, or a region header label) or `UNKNOWN`. Organic and ad URLs are unwrapped from Google
redirects and stripped of tracking parameters (`utm_*`, `gclid`, `srsltid`, `fbclid`, …). Mobile
headings (`[role=heading][aria-level=3]`) are read. Local-pack places (`[data-cid]`) become
`GOOGLE_LOCAL_PACK` candidates with only visible fields; their phone is stored on the lead.

### Text extraction

`extraction/visibleText.ts` joins text nodes with spaces and drops `script/style/noscript/template/svg/iframe`.
cheerio's `.text()` glued neighbouring elements (`info@acme.com` + `Call` → `info@acme.comcall`), so
emails and phones are now read from this visible text only.

### Entity resolution

After each crawl, `identity/resolver.ts` compares the lead with other leads of the same run that share
a phone, email or social profile, using `identity/matching.ts`:

| Signal | Weight |
|---|---|
| same domain | 100 (strong) |
| same business social profile (Facebook/Instagram/LinkedIn path) | 60 (strong) |
| same phone (E.164) | 30 |
| same email on a business domain | 30 |
| same free-mail email (gmail, outlook, …) | 10 |
| same / similar normalized name | 15 / 5 |

MERGE requires a strong signal and score ≥ 90: the newer lead gets `duplicate_of_lead_id`, is
DISQUALIFIED (never emailed separately), and its sources and missing contact fields go to the older
lead. Score 30–89 → FLAGGED only, both kept. The pair is locked (`FOR UPDATE`, id order) and stored as
(newer, older) with a unique index, so concurrent crawls make one decision. Same-domain duplicates are
still prevented by `leads (campaign_id, domain)`; concurrent captures append sources with an atomic
JSONB `||` update.

### Pipeline reliability fixes

- A stage with no pending work (e.g. every lead failed generation) now advances immediately; before,
  a campaign could sit in `SENDING` forever because no job was left to trigger the advance.
- Non-retryable AI errors (invalid key, no credits, model missing, …) fail the lead once with a readable
  reason (`Invalid API key (ANTHROPIC / model): …`) via BullMQ `UnrecoverableError`; the failure handler
  still finalizes the lead and advances the campaign. Rate limits and timeouts still retry.
- Send jobs of a stopped (FAILED) or deleted campaign are skipped.
- A crawl that throws marks its `website_crawls` row FAILED instead of leaving it RUNNING.
- `ensureCampaignRun` tolerates concurrent first captures (unique run number; losers reuse the winner).

### Sending modes

New campaigns are created with `test_mode = true`. `POST /api/campaigns/:id/live-mode` with
`{"confirm":"SEND REAL EMAILS"}` sets LIVE and records `live_enabled_at/by` plus an activity event;
`POST /:id/test-mode` switches back. PATCH cannot change the mode. A real send happens only when the
server's `TEST_MODE=false` **and** the campaign is LIVE. The dashboard shows a global TEST_MODE banner
and a per-campaign **Sending: TEST/LIVE** control.

### Retention

`modules/retention/retention.ts` (manual script, API, or BullMQ repeatable job when
`RETENTION_ENABLED=true`). See `CRAWLER_OPERATIONS.md`.
