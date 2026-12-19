# Lead Database & Multi-Source Discovery

Discover businesses from several sources, crawl their own websites for public contact details,
validate, deduplicate and score them, review them in the **Leads Database**, and add the ones you
choose to an existing campaign. Discovery never sends email.

Status as of 2026-12-19. "Tested" means an automated or manual test was actually run.

---

## 1. Architecture

```
New Discovery (dashboard / POST /api/lead-database/jobs)
   │  discovery_jobs + discovery_job_sources
   ▼
discovery-source queue ── one job per source ──► adapter.search(query, cursor)
   │   (per-source Redis rate limit, cursor saved after every page)
   ▼
normalize → prepareBusiness → identity match ──► business_leads  (+ discovery_results = source history)
                                  │ HIGH: merge · MEDIUM: new lead + flag · LOW: new lead
                                  ▼
discovery-crawl queue ── one job per website ──► crawl (SSRF-safe, robots.txt) → extract → validate
   emails (DNS, no SMTP) → Instagram enrichment (optional) → re-check duplicates → score
   │
   ▼
Leads Database (review, filter, select) ──► Add to Campaign ──► existing `leads` row with business_lead_id
                                                                   │
                                       existing campaign: Start → QUALIFYING → AI email → TEST/LIVE send
```

### No second campaign system

The project had no campaign-independent lead model: each `leads` row belongs to one campaign and
*is* the campaign–lead relationship. So:

| Concept in the brief | Implementation |
|---|---|
| Lead model (Lead Database) | `business_leads` (new) |
| CampaignLead | existing `leads` row with new `business_lead_id`; unique `(campaign_id, business_lead_id)` (and the existing `(campaign_id, domain)`) prevent duplicates |
| Lead source history | `discovery_results` (one row per record a source returned per job) |
| Contact evidence / validation records | existing `business_contacts` (now also keyed by `business_lead_id`, plus `contact_type`, `validation`, `last_seen_at`) |
| Crawl page records | existing `website_crawls` (now also keyed by `business_lead_id`, `discovery_job_id`) |
| Medium-confidence duplicate review | `business_lead_matches` |
| Campaign model, API, workers, AI email, TEST/LIVE, audit | unchanged and reused |

A new campaign Lead Source **Lead Database** (`discovery_mode = 'lead_database'`) skips scraping:
Start goes to ENRICHING → (nothing to crawl) → QUALIFYING, then the normal pipeline.

---

## 2. Source adapters

Every adapter implements `search()`, `normalize()`, `getSourceMetadata()`, `validateAvailability()`
and optionally `fetchDetails()` (`apps/api/src/modules/leadDatabase/sources/types.ts`). A source that
is unavailable is **skipped with a warning**; other sources continue.

| Source | Status | Needs | Notes |
|---|---|---|---|
| **Keyword search: Wikipedia + Wikidata** (`open_knowledge`) | Implemented; unit + integration tests; **real run 2026-12-19** (see §2a) | nothing | Wikipedia full-text search for each generated query → Wikidata official website (P856) and country (P17/P159). Notable companies only |
| **Our index** (`local_index`) | Implemented; integration test | nothing | Postgres full-text search over every business already crawled (name, category, description, site text) |
| **Link graph** (`link_graph`, job option "Follow links") | Implemented; unit + real run | nothing | One hop from relevant sites to linked businesses whose link text/domain names the product |
| **Website list** (`url_list`) | Implemented, tested (unit, integration, real run) | nothing | Seed URLs you already have; deduped by domain |
| **OpenStreetMap / Overpass** (`overpass`) | Implemented, tested with mocked HTTP (incl. server fallback). **Live verification pending** — on 2026-12-19 overpass-api.de answered 502 "at capacity" and overpass.kumi.systems / overpass.private.coffee answered with database runtime errors | optional `OVERPASS_API_URL` (comma-separated list = fallback servers, tried in order) | Industry → OSM tags (office=it, craft=roofer, …), name search fallback; country/state/city areas; 24 h Redis cache; 1 request per `OVERPASS_MIN_INTERVAL_MS`; attribution "© OpenStreetMap contributors, ODbL" shown in UI and CSV. The public instance asks automated users to run their own instance |
| **Brave Search API** (`brave_search`) | Implemented, tested with mocked HTTP. **Live verification pending (no key)** | `SEARCH_PROVIDER=brave`, `SEARCH_PROVIDER_API_KEY` | Official keyed API (independent index) — no Google result scraping. 20 results/page, up to 10 pages, 1.1 s between requests, directories filtered |
| **Business directories** (`directory:<slug>`) | Framework implemented, tested against a local fixture directory | a per-directory config | Each directory: URL template + CSS selectors (Sources page / `PUT /sources/directories`). robots.txt honoured, per-directory delay. **None shipped enabled** — check each directory's terms first |
| **Instagram Business Discovery** (`instagram_business`) | Enrichment adapter implemented, tested with mocked HTTP. **Live verification pending (no token)** | `INSTAGRAM_ACCESS_TOKEN`, `INSTAGRAM_BUSINESS_ACCOUNT_ID` | Looks up the Instagram profile a website already links; cannot search |
| Company website crawler | Implemented, tested | — | Runs for every lead with a website (stage, not a selectable source) |
| Facebook Pages, LinkedIn company pages, YouTube | **Not implemented** | — | Facebook public Page data needs Meta's Page Public Metadata Access review; LinkedIn company data needs partner approval; YouTube Data API was not built. Profile URLs found on websites are stored |
| Google Places, Meta Ad Library | **Not implemented** | — | See `CRAWLER_RESEARCH.md` §5 (owner excluded Google Cloud; Meta Ad Library doesn't cover ordinary US ads) |

Add a source: implement `DiscoverySourceAdapter`, add it to `BUILTIN_ADAPTERS` in `registry.ts`.

## 2a. Keyword discovery engine (no scraping services, no SERP scraping)

The user gives keywords, countries, business type and limits; no URLs. Everything below is our own
TypeScript (`apps/api/src/modules/leadDatabase/keyword/`, `sources/openKnowledge.ts`, `sources/localIndex.ts`).

1. **Query generation** (`queryExpansion.ts`): splits product from business type ("Leather Jacket
   Manufacturers" → product *leather jacket*, type *manufacturer*), adds trade synonyms (jacket → apparel,
   garment, outerwear) and B2B phrasings: "wholesale leather jacket suppliers USA", "leather garment
   factories USA", "private label leather jacket manufacturers", … Service businesses get service phrasings.
   Shown on the New Discovery form (*Search plan*) and logged when the job starts.
2. **Search** with permitted access only:
   - *Wikipedia + Wikidata APIs* (usage policy allows automated, rate-limited reads with a descriptive
     User-Agent). Only organizations are kept (people, films, albums, car models… are dropped via Wikidata
     classes/properties). 1 request/s, `maxlag` on Wikipedia, 429/503 waited out with `Retry-After`.
     Wikidata's `maxlag` is not sent: it includes query-service lag, which throttles editing bots and was
     110 s during testing, but has no effect on reads.
   - *Our index*: full-text search over the Lead Database (migration 0018, `search_vector`).
   - *Brave Search API* (optional, official keyed API): now searches every generated phrasing.
   - *Chrome extension capture* (existing): the user's own Google searches.
   - **Not used:** automated requests to Google/Bing/DuckDuckGo/Brave/Mojeek/Startpage result pages.
     On 2026-12-19 their robots.txt disallowed `/search` (DuckDuckGo: `/html`, `/lite`) for all agents.
3. **Pre-crawl filter** (`precheckCandidate`): directories/marketplaces/social, news/reference domains,
   and businesses whose source says they are in another country are recorded as skipped and never
   enter the Lead Database. The job's country is a *filter*: it is never written onto a lead.
4. **Crawl** (existing hybrid crawler: HTTP first, Playwright when the homepage is a JS shell; robots.txt,
   SSRF guard, depth/page limits, per-domain delay). New: visible-text sample (home/about/product pages,
   ≤ 20k chars) stored as `business_leads.site_text`; outbound links kept for link-graph discovery;
   **platform-wide politeness** — Shopify throttles per client IP across *all* stores, so Shopify sites
   (detected from robots.txt) share one Redis request slot (≥ 2.5 s apart, 3 s page delay);
   **HTTP 429/503** on a homepage defers the crawl 10 → 20 → 40 min instead of failing it.
5. **Relevance** (`relevance.ts`, 0–100, reasons stored per job result): keyword 40 (the product *phrase*
   must appear — "leather motorcycle jackets" counts, "leather" and "jacket" on unrelated lines do not),
   business type 20, country 20 (phone country/address/TLD; a site that only mentions another country
   scores 0), content type 10 (blogs, news, associations/non-profits capped), contactability 10.
   Results below the job's *Min relevance* (default 40 for keyword jobs) stay in the database but are
   excluded from the job's leads, counts and target.
6. **Link graph** (optional): from sites scoring ≥ 55, follow up to 10 outbound links per site (60 per
   job) whose text/domain mentions the product; never a second hop; privacy/cart/login links ignored.
7. Dedupe, contact extraction, email DNS validation, lead scoring, Add to Campaign and CSV are unchanged.

**Real test, 2026-12-19** — `npx tsx scripts/realKeywordDiscovery.ts "Leather Jacket Manufacturers" US "United States" 30`
(live Wikipedia/Wikidata, live websites, dev database):

- 9 generated queries + 5 Wikipedia phrasings → 46 results; 13 rejected before crawling (company based in
  FR/DE/IT/GB/CA/PL/IN per Wikidata); 32 businesses crawled (3 answered HTTP 429, were deferred 10 min,
  then crawled); 0 crawl failures in the final run (3 sites block bots with 403/robots and stay FAILED).
- Kept 12 (relevance ≥ 40): Wilsons Leather 99, Schott NYC 97, Lewis Leathers 92, AGV Sports 90, Hidesign 88,
  The Frye Company 87, Avirex 84, Mackage 82, Pelle Pelle 73, Reebok 72, Troop 66, Andrew Marc 59.
  Filtered 20 (Nike, Levi's, Spalding, Timberland, Chrome Hearts, National Beef, …).
- Extraction check: 33 primary emails/phones re-fetched from the page they were extracted from — 28 appear
  literally; 3 were Cloudflare-protected emails (decoded, correct); 2 were **false** ("hoop at home. Shop",
  "item at The Frye Company.com" read as addresses) — the deobfuscator was fixed and a regression test added.

**Known limitations**
- Coverage: Wikipedia/Wikidata list notable companies; small workshops and private-label factories are
  rarely there. For the open web, add a Brave Search API key or use the Chrome extension capture.
- Country: a foreign brand that sells in the USA (Lewis Leathers GB, Hidesign IN, Mackage CA with a US
  toll-free number) can pass when Wikidata has no country and the site mentions the USA.
- Relevance reads home/about/product pages only: G-III and Aerostich (real leather outerwear makers) were
  filtered because those pages never name "leather jacket". Lower *Min relevance* to review borderline ones.
- Site blocking (403, robots.txt) is respected, never bypassed.

## 3. Website crawling & extraction

Reuses the existing crawler (`modules/discovery/crawler`), extended:

- **SSRF protection** (`lib/safeFetch.ts`): http/https only, no credentials in URLs, internal names
  (`localhost`, `*.internal`, `metadata.google.internal`) refused, private/loopback/link-local
  (incl. `169.254.169.254`)/CGNAT/multicast/reserved IPv4+IPv6 refused — checked inside the
  connection's DNS lookup (no DNS-rebinding gap); every redirect re-validated, max 5. Playwright
  requests go through the same checks; browser contexts are isolated (no downloads, no service workers).
- Oversized and compressed responses: the decoded stream is cut at `CRAWLER_MAX_HTML_BYTES`.
- HTTP first, Playwright only for JS-only homepages; robots.txt (RFC 9309); depth/page limits; delay;
  one crawl per domain at a time (Redis lock); retries with exponential backoff (network/5xx/429);
  canonical URLs treated as visited; sitemap fallback; `/contact` and `/about` probed only when the
  homepage links none (`/contact-us`, `/about-us` only after a 404).
- Emails from visible text, `mailto:`, Cloudflare-protected addresses, `[at]/[dot]`, JSON-LD — never
  from scripts/styles/templates; text nodes are joined with spaces so neighbouring elements can't glue
  into fake addresses. Each email is classified (INFO, CONTACT, SALES, SUPPORT, MARKETING, GENERAL,
  PERSONAL, OTHER) — classified, never generated from names.
- Phones via libphonenumber → E.164 + original text + country + calling code. The default region is
  the job's country; **with no country, only "+…" numbers are accepted** (no invented codes).
- Every contact is stored with its source page and method (`business_contacts`).

## 4. Email validation (no SMTP)

`modules/leadDatabase/emailValidation.ts`. Statuses: `INVALID` (syntax or domain doesn't exist),
`DISPOSABLE`, `SYNTAX_VALID` (DNS couldn't be checked), `DOMAIN_VALID` (domain exists, no MX),
`MX_VALID` (MX present — **not** proof of delivery). Role-based addresses are flagged separately
(`email_role_based`); `ROLE_BASED`/`SMTP_UNCONFIRMED`/`UNKNOWN` exist in the enum, but the code never
probes SMTP and never sends verification emails.

## 5. Deduplication

`identity.ts` + `ingest.ts` + `enrich.ts`. Identity key = domain, else name + city + country +
phone/address/external id (unique index → concurrent inserts converge).

| Signal | Weight |
|---|---|
| same domain | 100 |
| same business social profile | 60 |
| same normalized name + city | 40 |
| same street address (same city) | 30 |
| same phone (E.164) | 30 |
| same business email / free-mail email | 30 / 10 |
| similar name | 5 |

HIGH (merge, fill blanks only): domain/social with score ≥ 90, or name + city + address.
MEDIUM (score 40–89): new lead + `business_lead_matches` FLAGGED for review. LOW: separate lead.
Names are normalized (case, diacritics, punctuation, "&", legal forms Ltd/LLC/GmbH/Pvt… removed;
non-Latin names kept). Duplicates are re-checked after crawling (when emails/phones are known);
HIGH matches point the newer lead at the older one (`duplicate_of_id`) and move source history.

## 6. Scoring

`scoring.ts`, 0–100, configurable with `LEAD_SCORING_WEIGHTS`:

website 12 · contact evidence on own site 13 · email syntax 8 · email domain 8 · MX 10 · phone 10 ·
industry match 10 · location match 10 · contact page 6 · source reliability 7 · freshness 6.

Excellent 80–100, Good 60–79, Average 40–59, Low 0–39. A website alone scores < 40. Confidence
(0–100, separate) grows with independent sources, own-domain evidence and a successful crawl.

## 7. Jobs, queues, workers

Statuses: PENDING, QUEUED, RUNNING, PAUSED, COMPLETED, COMPLETED_WITH_WARNINGS, FAILED, CANCELLED.
Queues `discovery-source` (concurrency `DISCOVERY_SOURCE_CONCURRENCY`) and `discovery-crawl`
(concurrency `CRAWLER_CONCURRENCY`); crawl → extract → validate → dedupe → score run as one idempotent
job per website so a retry never half-applies a lead. Retries: crawls 3 attempts (exponential from 5 s);
sources 6 attempts (30 s, 1 m, 2 m, 4 m, 8 m — public data servers are often briefly overloaded) and resume
from the saved cursor. After the last attempt a source is FAILED (job continues) and a lead's crawl is
FAILED (never left PENDING).

**Live log.** Every job writes an event log (`discovery_job_events`, migration 0017, deleted with the
job): job created/paused/resumed/cancelled/retried/finished, source started/skipped/finished/gave up,
each search ("searching \"dentist in Austin, TX, US\" — query 2/5") and how many records it returned,
each record (new / merged / possible duplicate / skipped with reason), each crawl ("Crawling acme.com",
then emails, phones and score, or the failure), and each retry with attempt number and wait. Logging is
best-effort and never fails a job. The job page shows it in the **Live log** panel (polls every 2 s
while the job runs, follows the newest line unless you scroll up).
Paused jobs and busy domains re-queue themselves with a delay. Worker boot re-enqueues every
QUEUED/RUNNING job (`recoverDiscoveryJobs`). Graceful shutdown closes workers then the browser.
Stats are computed with SQL (no lead list in memory); finished jobs keep a snapshot.

### Overpass reliability

The public Overpass servers are shared, volunteer-run and frequently overloaded (HTTP 429/502/503/504,
or a "runtime error" remark). The adapter treats those as temporary: it tries the next server in
`OVERPASS_API_URL`, and when all are busy the source job retries with the long backoff above. A 4xx
(bad query) is not retried. For regular or large jobs run your own instance (the
[Overpass API installation guide](https://wiki.openstreetmap.org/wiki/Overpass_API/Installation);
a country extract is enough) and put its `/api/interpreter` URL first. No self-hosted Overpass is
bundled in docker-compose: it needs tens of GB and a long initial import.

## 8. API (`/api/lead-database`, admin session or master token; extension tokens refused)

| Route | Purpose |
|---|---|
| `GET /overview` | Totals for the overview page |
| `GET /leads` | Paginated, filterable list (search, industry, country, city, source, jobId, minScore, maxScore, quality, emailStatus, hasEmail, hasPhone, hasWebsite, status, inCampaign, excludeDuplicates, sort) |
| `GET /leads/ids` | IDs of all matches (≤ 5,000) for "select all" |
| `GET /leads/export.csv` | Streamed CSV of matching leads (never DO_NOT_CONTACT/REJECTED; OSM attribution column) |
| `GET /leads/:id` | Lead, contacts with evidence, source history, crawls, matches, campaigns |
| `PATCH /leads/:id` | `{ status: NEW \| REVIEWED \| REJECTED \| DO_NOT_CONTACT }` |
| `POST /leads/add-to-campaign` | `{ campaignId, ids? \| filter?, excludeDuplicates? }` → added / alreadyInCampaign / skipped with reasons |
| `POST /jobs`, `GET /jobs`, `GET /jobs/:id` | Create / list / detail |
| `GET /jobs/:id/events?after=<id>&limit=` | Live log: events after the cursor, oldest first; without `after`, the latest `limit` (≤ 500) |
| `POST /jobs/:id/pause \| resume \| cancel \| retry`, `DELETE /jobs/:id` | Lifecycle (delete keeps leads) |
| `GET /sources`, `PATCH /sources/:id` | Source status (no secrets), enable/disable |
| `PUT /sources/directories`, `DELETE /sources/directories/:slug` | Directory configurations |

Writes are rate-limited per user (30/min), CSV export 10/min. Inputs validated with zod.

## 9. Add to Campaign rules

Allowed into DRAFT or PAUSED campaigns (and ENRICHING for capture/Lead Database campaigns). Skipped:
no email, INVALID/DISPOSABLE email, DO_NOT_CONTACT/REJECTED, duplicates (default), suppression list,
any earlier unsubscribe/bounce/complaint for that address. A lead already in the campaign is counted,
not re-added. Nothing is sent; new campaigns are TEST; LIVE needs the typed confirmation.

## 10. Dashboard

Sidebar **Lead Discovery**: Overview (`/discovery`), New Discovery, Discovery Jobs (+ job detail),
Leads Database (filters, selection incl. "select all matching", Add to Campaign, CSV, lead profile
drawer with evidence and history), Sources (status, enable/disable, directory editor).
Campaign form: Lead Source **Lead Database**. Built and type-checked; **not clicked through in a browser**.

## 11. Configuration

See `.env.example`: `SEARCH_PROVIDER`, `SEARCH_PROVIDER_API_KEY`, `OVERPASS_API_URL`,
`OVERPASS_MIN_INTERVAL_MS`, `INSTAGRAM_ACCESS_TOKEN`, `INSTAGRAM_BUSINESS_ACCOUNT_ID`,
`META_GRAPH_API_VERSION`, `DISCOVERY_MAX_LEADS_PER_JOB`, `DISCOVERY_SOURCE_CONCURRENCY`,
`DISCOVERY_RECRAWL_DAYS`, `EMAIL_VALIDATION_ENABLED`, `LEAD_SCORING_ENABLED`, `LEAD_SCORING_WEIGHTS`,
`CRAWLER_ALLOW_PRIVATE_HOSTS` (keep `false`). Existing crawler variables keep their names
(`CRAWLER_CONCURRENCY` = the brief's CRAWLER_MAX_CONCURRENCY, `CRAWLER_REQUEST_TIMEOUT_MS` =
CRAWLER_REQUEST_TIMEOUT). `GOOGLE_MAPS_API_KEY` is not used (Places not implemented).

## 12. Deployment

```powershell
npm run build:shared
cd apps\api; npm run db:migrate          # applies 0015_lead_database_discovery_jobs
# Docker:
docker compose up -d --build
docker compose run --rm api node dist/db/migrate.js
docker compose restart api worker
```

Migration 0015 is additive (rollback: drop `discovery_sources`, `discovery_jobs`,
`discovery_job_sources`, `business_leads`, `discovery_results`, `business_lead_matches`; drop
`leads.business_lead_id`, `business_contacts.business_lead_id/contact_type/validation/last_seen_at`,
`website_crawls.business_lead_id/discovery_job_id`; restore NOT NULL on the two `lead_id` columns and
`website_crawls.campaign_id` once no Lead Database rows remain).
