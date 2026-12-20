# Crawler Project Audit (Phase 0)

Audit of the existing B2B lead generation platform, done before designing the custom multi-source
discovery and crawler engine. No production code was changed in this phase.

Audit date: 2026-12-17. Findings come from the source code, not only the README.

---

## 1. Summary

The platform is a working, resumable pipeline (`scrape → ingest → qualify → generate → send`) whose
discovery layer depends entirely on **Apify actors**. Everything downstream of ingestion (qualification,
AI email generation, SMTP sending, suppression, resume) is source-agnostic once a row exists in
`leads`. That makes **ingestion into `leads`** the natural integration seam: a new discovery engine
can replace the `SCRAPING`/`ENRICHING` stages and hand rows to the existing `QUALIFYING` stage
without touching generation or sending.

Five findings change how the brief should be executed. Each needs a decision or a fix before or during
implementation:

1. **There is no TEST_MODE any more.** The brief assumes it exists ("Never remove TEST_MODE",
   "Keep TEST_MODE=true"). It was removed earlier: campaigns are created with `testMode: false`
   (`apps/api/src/routes/campaigns.ts:190`), the email provider factory accepts only `smtp`, and
   `leads.is_test_send` is described in the schema as a legacy column. **Any end-to-end test that lets
   a discovered lead reach the SENDING stage will send a real email.** A send-safety mechanism must be
   restored before end-to-end testing (see §9).
2. **There is no automated test framework.** No test files, no Jest/Vitest config. A test runner must
   be added as a dev dependency before Phase 2.
3. **The project is not a git repository.** "Meaningful commits" isn't possible. Phase boundaries will
   be reported in writing instead, unless git is initialized.
4. **Website crawling today is homepage-only.** `websiteQualifier.ts` fetches one page (10s timeout,
   Playwright fallback when the body has fewer than 300 characters of text). It doesn't read robots.txt,
   follow internal links, cap response size, or extract emails from pages. Leads whose scraper record has
   no email are **disqualified** (`qualifyWorker.ts`, failure stage `EMAIL_DISCOVERY_FAILED`). A real
   site crawler that finds public contact emails therefore adds value directly to the existing pipeline.
5. **Lead cleaning rejects businesses without a website** (`cleanLeadRecord` in `lib/cleaning.ts`).
   Social-only businesses (Instagram/Facebook pages with no site) can't enter `leads` today. The brief's
   `requireWebsite` filter implies they should be optional; this needs a defined policy.

---

## 2. Repository layout

| Path | Contents |
|---|---|
| `apps/api` | Express API (`src/server.ts`) and BullMQ worker process (`src/worker.ts`) |
| `apps/web` | Next.js 14 App Router dashboard |
| `packages/shared` | Zod schemas and enums shared by api and web (`schemas.ts`, `enums.ts`) |
| `docker-compose.yml` | postgres, redis, ollama, api, worker, web |
| `apps/api/Dockerfile` | Installs Playwright Chromium system libraries and browser |
| `.env.example` | All environment variables (see README) |

Tooling: npm workspaces, TypeScript, Drizzle ORM (SQL migrations in `apps/api/src/db/migrations`),
BullMQ on Redis, pino logging, `tsx` for development.

Size: about 12,000 lines of TypeScript in `apps/api/src`. Largest files: `db/schema.ts` (735),
`services/emailGenerator.ts` (718), `routes/campaigns.ts` (711), `routes/ai.ts` (690),
`services/multiScraperRunner.ts` (517).

---

## 3. Existing discovery path (to be replaced/extended)

### Flow

```
POST /api/campaigns/:id/start
  → orchestrator.startCampaign → status SCRAPING → scrapeQueue "start"
scrapeWorker
  → apifyScraper.startScrapeRun → multiScraperRunner.startMultiScrapeRun
     (one campaign_scraper_runs row per selected scraper config, ≤ MAX_CONCURRENT_SCRAPERS in parallel)
  → pollScrapeQueue (every 8s) → pollMultiScrapeRun → SUCCEEDED | PARTIAL | FAILED
  → status ENRICHING → ingestQueue
ingestWorker
  → ingestNextBatch → ingestNextMultiBatch (pages Apify datasets by cursor, INGEST_BATCH_SIZE)
  → normalizeActorItem (output mapping) → cleanLeadRecord → dedupeBatch → findDuplicate
  → insert into leads (ON CONFLICT (campaign_id, domain) DO NOTHING) or merge into existing row
  → when drained: prepareScrapeTopUpIfNeeded (≤ SCRAPE_TOP_UP_MAX_ATTEMPTS) or status QUALIFYING
```

### Key files

| File | Role |
|---|---|
| `services/apifyScraper.ts` | Single-actor legacy path, top-up logic, `ingestNextBatch` entry point |
| `services/multiScraperRunner.ts` | Multi-actor start/poll/ingest, over-fetch, duplicate merge, source attribution |
| `services/scraperConfigs.ts`, `scraperPresets.ts`, `scraperCrypto.ts` | Actor configs, input templates, output mappings, encrypted tokens |
| `workers/scrapeWorker.ts`, `workers/ingestWorker.ts` | Queue consumers for the two discovery stages |
| `lib/cleaning.ts` | `normalizeDomain`, `normalizeUrl`, `normalizeEmail`, `isValidEmail`, `isValidUrl`, `normalizeCompanyName`, `cleanLeadRecord`, `dedupeBatch` |

### Coupling to Apify

`campaigns` has Apify-specific columns (`apify_run_id`, `apify_dataset_id`, `apify_status`,
`scrape_ingest_cursor`), and the orchestrator's `SCRAPING` case decides between "start" and "poll"
by checking `campaign.apifyRunId`. A new engine needs its own state, not these columns. Apify should
become one provider behind the new interface, as the brief requires.

---

## 4. Reusable components

| Component | Reuse for | Gaps |
|---|---|---|
| `lib/cleaning.ts` normalizers | URL, domain, email normalization | No phone normalization (raw strings compared exactly); company-name normalization only |
| `multiScraperRunner.findDuplicate` / `mergedLead` / `appendSource` | Starting point for entity resolution | Matches by exact domain, email, raw phone, or exact name+city, scoped to one campaign run; first match wins; "fill blanks" merge policy |
| `leads.lead_sources` (JSONB) | Source attribution per lead | Shape is Apify-specific (`actorId`, `scraperConfigId`) |
| `services/websiteQualifier.ts` | `fetchPageForAnalysis`, `analyzeHtml`, `extractPageFacts`, `findContactPageUrl`, Playwright launcher | Homepage only, no robots.txt, no size cap, launches a new browser per render, fixed user agent with a placeholder URL |
| `services/leadEvents.recordLeadEvent` | Progress timeline for the Live Activity UI | — |
| `services/campaignRuns` | Run snapshots and stats | — |
| `queues/orchestrator` | Stage machine and resume model (`enqueueCurrentStage`, `resumeAllInFlightCampaigns`) | `SCRAPING`/`ENRICHING` cases are Apify-specific |
| `workers/pauseGuard.deferIfPaused` | Pause support for new workers (re-checks after 15s) | — |
| `queues/names.DEFAULT_JOB_OPTIONS` | `attempts: 3`, exponential backoff from 5s | — |
| `lib/redis.createRedisConnection` | BullMQ connections | No shared rate-limiter helper yet |
| `ai/service` + routing | AI-assisted extraction (feature `GENERAL_AI` or `LEAD_ANALYSIS`) if needed | — |
| `cheerio`, `playwright`, `undici` | Already dependencies — crawler needs no new HTML/browser library | — |

Not present and needed: a phone-number library (e.g. `libphonenumber-js`), a robots.txt parser
(or a small in-house one), a test runner.

---

## 5. Database constraints that affect the design

- `leads` unique index `(campaign_id, domain)`. Postgres treats NULLs as distinct, so leads without a
  domain never conflict — website-less leads would need a different idempotency key.
- `leads.campaign_id` is required: every lead belongs to exactly one campaign. A business found in
  several campaigns is stored once per campaign. A global "business" entity shared across campaigns
  would be a new table, with `leads` remaining the per-campaign outreach record.
- Duplicate-send protection already works across campaigns (by email/domain) at send time, so
  per-campaign duplication doesn't cause double sends.
- `campaign_status` enum: `DRAFT, SCRAPING, ENRICHING, QUALIFYING, GENERATING_EMAILS, SENDING, PAUSED,
  COMPLETED, COMPLETED_WITH_WARNINGS, FAILED`. A new discovery stage can reuse `SCRAPING`/`ENRICHING`
  (avoids an enum migration) or add a value (additive `ALTER TYPE ... ADD VALUE`).
- `lead_failure_stage` already has `SCRAPING_FAILED` and `EMAIL_DISCOVERY_FAILED`.
- Migrations are additive and use `IF NOT EXISTS`. File numbering has a duplicate `0006_*` and no
  `0009`; the Drizzle journal is the source of truth, so new migrations must be added to
  `meta/_journal.json` with a `when` greater than the last entry.
- Drizzle snapshots exist only for `0000` and `0010`, so `drizzle-kit generate` may produce a noisy
  diff. Hand-written SQL migrations (as done for `0011`, `0012`) are the safer path.

---

## 6. Integration points for the new engine

| Seam | Proposal |
|---|---|
| Campaign configuration | Add discovery settings to campaigns (selected providers, filters, crawl depth) — new nullable columns or a related table; existing campaigns keep the Apify path |
| Orchestrator `SCRAPING` / `ENRICHING` | Branch on campaign discovery mode: Apify (existing) or discovery engine (new queues) |
| Ingestion | Discovery engine writes resolved businesses into `leads` with `scrape_status = SCRAPED` and full source attribution, then sets status `QUALIFYING` and calls `enqueueCurrentStage` — qualification, generation and sending stay unchanged |
| Qualification | Crawl results (emails, contact page, social links, page facts) are written to the lead before qualification; the qualifier can reuse stored crawl HTML/facts rather than re-fetching |
| Apify | Wrapped as a `DiscoveryProvider` (legacy/fallback), keeping `scraper_configs` |
| Dashboard | `NewCampaignModal.tsx` / `RerunCampaignModal.tsx` for source selection; campaign detail page and `LeadsTable`/`LeadDrawer` for source and advertiser evidence; Live Activity reuses `lead_events` |
| Settings | New "Discovery Sources" settings page following the `settings/scrapers` pattern (status, test, enable) |

---

## 7. Risks and breaking-change considerations

| Risk | Mitigation |
|---|---|
| Changing orchestrator stages breaks in-flight Apify campaigns | Branch by campaign mode; default existing rows to Apify mode |
| Loosening the "website required" rule lets website-less leads reach generation | Gate by campaign filter; qualification already disqualifies leads without email |
| Crawler load on third-party sites | Per-domain concurrency and delay via Redis, robots.txt, page/size/depth caps |
| Playwright per URL is expensive (a new browser per render today) | HTTP first; shared browser pool with bounded concurrency for fallback only |
| Storing restricted provider data (Google Places content has caching limits) | Provider-scoped tables with retention metadata; keep only permitted fields/IDs long-term |
| Real email sends during testing (no TEST_MODE) | Restore a send-safety switch before end-to-end tests (§9) |
| Advertiser misclassification | Evidence table with explicit `VERIFIED/UNVERIFIED/NOT_FOUND/INACCESSIBLE` and verification method; no inference from tags/scripts |

---

## 8. Source availability — to be verified in Phase 1

These are questions for the research phase, not conclusions. Each must be checked against current
official documentation before any code is written for it.

| Source | Question to answer |
|---|---|
| Google Search (organic) | Is an official programmatic search API available to new customers today, and under what quota/price? Automated scraping of Google result pages isn't a compliant option. |
| Google Search sponsored ads | Is there any authorized way to observe live sponsored placements for arbitrary queries? The Google Ads API covers only accounts you manage. |
| Google Ads Transparency Center | Is there an official API or bulk export? If not, what is permitted? |
| Google Places API (New) | Text Search fields, field masks, pricing SKUs, caching/storage limits (Place ID storable; most content time-limited) |
| Meta Ad Library API | Coverage (political/issue ads globally; other ads only for EU/UK delivery), identity verification and token requirements |
| Instagram Business Discovery | Requires a connected Instagram professional account and Facebook Page; lookup by username only — no keyword search |
| Facebook Pages | What public Page search/read is available to an app without Page ownership today |
| Own website crawler | Fully under our control; constrained by robots.txt, site terms and privacy law |

Practical expectation, to be confirmed: the **website crawler** and **Google Places** are the two
sources that can likely be implemented and tested now; Meta sources need app review/credentials; live
Google sponsored-placement collection likely has no authorized general API.

---

## 9. Decisions needed before implementation

1. **Send safety.** Restore a global send-disable mode (e.g. reintroduce `TEST_MODE` routing sends to a
   console/no-op provider) so crawler end-to-end tests can't email real businesses. Recommended.
2. **Test framework.** Add Vitest (dev dependency) to `apps/api`. Recommended.
3. **Version control.** Initialize git so each phase can be a separate commit. Optional.
4. **Website-less businesses.** Allow them into `leads` when the campaign doesn't require a website?
   Recommended: yes, behind the `requireWebsite` filter (default on, preserving today's behavior).
5. **Credentials available now.** Which of Google Cloud (Places / Custom Search), Meta app + token, and
   Google Ads account access exist? Providers without credentials will be built against mocks and stay
   disabled.

---

## 10. Phase 0 result

- Files created: `docs/CRAWLER_PROJECT_AUDIT.md`
- Production code modified: none
- Migrations: none
- Tests run: none (no test framework exists)

---

# Second audit (2026-12-17) — findings before the hardening pass

Code was compared with the docs. Findings, most severe first; all were fixed unless marked.

| # | Severity | Finding | Outcome |
|---|---|---|---|
| 1 | Critical | The Chrome extension used the master `ADMIN_API_TOKEN`, which grants every `/api/*` route (campaigns, sending, AI keys, admin users). Comparison was not constant-time. | Fixed: scoped hashed extension tokens on `/api/ext/*`; master token constant-time and refused there |
| 2 | High | Stopping a campaign (status FAILED) did not stop send jobs already queued — they could still send. | Fixed: send worker skips stopped/deleted campaigns |
| 3 | High | A campaign whose leads all failed before sending could stay in `SENDING` forever (no job left to trigger the advance). Found in an end-to-end run. | Fixed: stages with no pending work advance immediately |
| 4 | High | Crawler extracted emails from `<script>`/`<template>` and glued neighbouring elements' text (`info@acme.com` + `Call` → `info@acme.comcall`); same for phones and local-pack text. | Fixed: `visibleText` helper |
| 5 | High | Concurrent captures into a new campaign raced on run creation (unique violation → capture failed) and lost source-history entries (read-modify-write). Found by tests on a fresh DB. | Fixed: conflict-tolerant run creation; atomic JSONB append |
| 6 | Medium | Sponsored status used a region-wide label, so a label inside one ad verified its neighbours; ambiguous units were "UNVERIFIED". | Fixed: per-unit / region-header association; UNKNOWN |
| 7 | Medium | Invalid AI key: each lead retried 3× and the dashboard showed raw provider JSON. | Fixed: readable reason, `UnrecoverableError` for non-retryable codes |
| 8 | Medium | A crawl that threw left its `website_crawls` row `RUNNING` forever. | Fixed |
| 9 | Medium | Deduplication was domain-only; no detection of the same business on two domains. | Fixed: confidence-based resolver (MERGE/FLAG) |
| 10 | Medium | No retention for raw ad HTML / crawl details. | Fixed: retention with dry run, protection, schedule (off by default) |
| 11 | Medium | New campaigns copied the env TEST_MODE, so a live environment created LIVE campaigns with no confirmation; no per-campaign mode in the UI. | Fixed: TEST by default, typed confirmation, audit, banner + badge |
| 12 | Low | Result URLs kept tracking parameters (`srsltid`, `utm_*`, `gclid`). | Fixed |
| 13 | Low | Directory list included real retailers (homedepot.com, lowes.com, apple.com, hometown.com). | Fixed |
| 14 | Low | No log redaction for tokens/keys (none were logged, but nothing prevented it). | Fixed: pino redact paths |
| 15 | Info | No lint configuration in the repo. | Not fixed — documented |
| 16 | Info | Docs said "parser not yet verified"; still true — no real capture exists. | Process added; validation PENDING |
| 17 | Info | Local/map pack not parsed. | Added (hand-built fixtures only) |

---

# Third audit (2026-12-19) — before the multi-source Lead Database

| Finding | Consequence for the design |
|---|---|
| No campaign-independent lead model; `leads` rows are campaign-scoped and are the campaign–lead link | New `business_leads`; Add to Campaign inserts existing `leads` rows with `business_lead_id` (no second campaign system) |
| `business_contacts` / `website_crawls` required a campaign lead | Made reusable (nullable lead_id + business_lead_id) instead of duplicate tables |
| Crawler fetched any URL incl. private IPs and followed redirects blindly | SSRF guard for every crawl (campaign and discovery) |
| Phones defaulted to the US region | Lead Database uses the job's country, or none |
| ASCII-only company-name normalization erased non-Latin names | New Lead Database normalizer (campaign helper unchanged) |
| drizzle renders a bare `"id"` for columns inside select-list subqueries | Found by tests; fixed with fully qualified identifiers |

---

# Fourth audit (2026-12-19) — before Custom Crawler + AI Email & WhatsApp outreach

| Finding | Consequence for the design |
|---|---|
| Campaigns had no review step: GENERATING → SENDING queued every READY email | `campaigns.require_approval` + `leads.email_review`; SENDING queues only approved emails, the send worker re-checks; rejected emails no longer hold the campaign open. Default `false` keeps existing campaigns unchanged |
| One sender-only outreach profile; prompts were website-redesign specific | Profile table extended (offer, ICP, value proposition, tone, length, CTA, WhatsApp intro, default) and used as several profiles; a campaign picks one; profile pitches validated against invented relationships / contacts |
| Campaign pipeline assumed email (qualify disqualified leads without email; GENERATING counted every NOT_READY lead) | Channel-aware qualify, generate and completion conditions (EMAIL / WHATSAPP / MULTI_CHANNEL) |
| Add to Campaign required an email | Channel-aware: WhatsApp campaigns need a published WhatsApp number not opted out; a suppressed email is not copied into multi-channel campaigns |
| No WhatsApp code; crawler did not distinguish WhatsApp numbers from phones | `wa.me` / `api.whatsapp.com` links extracted as WHATSAPP contacts with source page; a plain phone is never treated as WhatsApp |
| Baileys is ESM-only, the API is CommonJS | Loaded with a real dynamic import in the worker only; verified from compiled `dist/` |
| Baileys' file auth store is not for production | Encrypted per-key Postgres store reusing the AI key encryption; transactional writes |
| API and worker are separate processes; sockets must live in one place | Sockets in the worker, Redis lock per number, pub/sub signals + 30 s reconcile, per-account BullMQ send queues started only on the worker holding the socket |
| Webhook routes received parsed JSON only | `/webhooks/whatsapp` skips the JSON parser so the HMAC signature is verified on the raw body |
| Group JIDs parsed as phone numbers (found by a test) | Only `s.whatsapp.net` / `c.us` JIDs map to numbers |

# Fifth audit (2026-12-19) — irrelevant leads in the "Roofing Contractors" job

Job `ndt1kzzplr4vohu6mqzmlve2` (keywords: roofing contractor, roofer, roof repair, roof replacement,
commercial roofing, residential roofing; category "Roofing Contractors"; industry "Home Services";
Arkansas, US; sources: Wikipedia + Wikidata, our index) qualified ucfknights.com, mlssoccer.com,
virginia.gov, indy.gov, seattle.gov, coachusa.com, target.com, redroof.com, newellbrands.com and others.
Traced end to end; root causes, in order of impact:

1. **Search phrasing.** Wikipedia full-text search for "roofer in USA" / "roof repair in USA" returns
   articles that merely mention the words: live check — "roofer in USA" → Heritage USA, Texas, Virginia,
   Washington D.C., "The Beatles' rooftop concert", Green roof, T-Mobile US. Stadium articles mention
   their roofs, hotel chains are named "Roof". The state (Arkansas) was never put into any query.
2. **The job's category was copied onto every result.** `openKnowledge.normalize` (and Brave, URL list)
   set `category = job.category`, so every result's name/description text contained "Roofing
   Contractors": the keyword "roofing" was "found" in every lead and "contractor" counted as a
   business-type signal everywhere. This is why uncrawled hotels and cities scored 50.
3. **Generic words were product terms.** "roofing contractor, roof repair, roof replacement, commercial
   roofing, residential roofing" expanded to terms {roofing, roofer, roof, repair, replacement,
   commercial, residential}; any site with "commercial", "residential", "repair" covered 3–5 of 7.
4. **Business-type vocabulary was generic.** contractor = licensed, insured, estimate, installation,
   repair; services = service, appointment, book, quote — present on every city, stadium and retail site.
5. **Country = any US phone.** One +1 number gave the full 20 points; Brave stamped the searched country,
   city and state on each result.
6. **One blended score.** keyword 40 + type 20 + country 20 + content 10 + contact 10, threshold 40:
   type + country + contact alone (50) passed, so seattle.gov scored 90 and Red Roof Inn 50.
7. **Email extraction** kept every address on staff directories (ucfknights.com/staff-directory: 238
   personal addresses, mostly on athletics.ucf.edu); no notion of the business's own domain.

Fix (classification/): industry taxonomy with false friends and per-type evidence; unrelated-kind
detector (government, education, sports, hospitality, transport, automotive, retail, …); separate
industry relevance and business-type confidence; evidence-based country status; email assessment;
statuses QUALIFIED / PARTIALLY_ENRICHED / CONTACT_MISSING / CRAWL_FAILED / NEEDS_REVIEW / REJECTED;
search metadata kept per result; pre-crawl rejection with reasons; company-article Wikipedia search.
Regression tests: `test/leadDatabase/leadQualification.test.ts` with the real metadata in
`test/fixtures/roofingRegression.json`. Evaluation results: see below.

#### Evaluation results (2026-12-19)

**1. Offline set (60 real leads from job `ndt1kzzplr4vohu6mqzmlve2`, hand-labelled: 14 relevant, 43 irrelevant, 3 ambiguous excluded).**
Tuned on this same set, so these numbers are optimistic.

| Mode | TP | FP | FN | TN | Precision | Recall | Type correct |
|---|---|---|---|---|---|---|---|
| With website text | 14 | 0 | 0 | 43 | 1.00 | 1.00 | 12/14 |
| Search metadata only (pre-crawl) | 11 | 0 | 3 | 43 | 1.00 | 0.79 | 12/14 |

**2. The original job re-checked (`POST /jobs/:id/requalify`).** Old: seattle.gov 90, coachusa 80, ucfknights 75, virginia.gov 70,
target 65, redroof 50 — all "relevant" at threshold 40. Now: all 9 named negatives REJECTED; ABC Supply CONTACT_MISSING,
QXO/becn, Owens Corning, CertainTeed, Johns Manville, Carlisle PARTIALLY_ENRICHED, GAF CRAWL_FAILED, CentiMark NEEDS_REVIEW (country unknown).
Totals: REJECTED 43, NEEDS_REVIEW 7, QUALIFIED 1, PARTIALLY_ENRICHED 6, CONTACT_MISSING 2, CRAWL_FAILED 1.

**3. Fresh controlled live job `utudjciaqiuiryzfrx1lmf6t`** (same keywords, US/Arkansas, open_knowledge + local_index, default types).
Not used for tuning except one fix found in it (an oil refiner described as "Oil company" was labelled shingle manufacturer; fixed and re-checked).

- 80 candidates rejected **before crawling**. 7 of the 9 named negatives were rejected this way: seattle.gov, virginia.gov, indy.gov, ucfknights, mlssoccer, target, redroof.
  coachusa and newellbrands were rejected after classification. Result: 0 of the 9 were kept.
- Accepted (QUALIFIED / PARTIALLY_ENRICHED / CONTACT_MISSING / CRAWL_FAILED) = 10. Nine are clearly roofing-industry: ABC Supply, QXO, Carlisle, CertainTeed, GAF, Johns Manville, Ludowici,
  Owens Corning, Standard Industries. One is borderline: Crane Group, a materials group whose site mentions roofing.
  **Precision is 0.90 strict and 1.00 lenient.**
- Review queue = 11. One is clearly irrelevant: pimlicoplumbers (no description, crawl failed). The other 10 are roofing or building-material businesses with an unconfirmed country or type.
  Several of them are non-US: BMI, AHI and Tarmac.
- Recall against the 8 named positives (ABC, Owens Corning, GAF, CentiMark, CertainTeed, JM, QXO, Carlisle): **accepted 7/8 = 0.875** (CentiMark is in review), **kept 8/8 = 1.00**.
- Non-US roofing companies with an HQ outside the US were rejected as country MISMATCH: Braas Monier, Roeslein, Brickworks, Holcim.
- Logs: 129 CLASSIFY and 211 QUALIFY events, plus 80 "REJECTED before crawl" events, each with its reason.

**Limitations.** No real local roofing contractors (the target audience) come back from Wikipedia. It only knows large manufacturers and distributors.
Finding contractors needs a configured web search provider (Brave key), the Google capture extension, Overpass/OSM, or a seed URL list.
