# Crawler Operations

## Monitoring

- **Campaign → Discovery tab:** captures, leads vs target, crawled/pending/failed, emails and phones
  found, verified advertisers, ad observations.
- **Live Activity:** `Lead Found`, `Email Found` / `Email Missing`, crawl errors, capture summaries.
- **Lead evidence:** `GET /api/discovery/leads/:id/evidence` shows sources, ads, crawl pages and
  every extracted contact with its page.
- **Health:** `GET /health` → `testMode`.
- **Queue:** `website-crawl` in Redis (BullMQ). Worker logs: `website crawled`, `enqueued website crawl jobs`.

## First real capture — check the parser (PENDING)

The SERP parser (organic, sponsored, local pack) is tested only on hand-built pages. After the first
real captures:

1. Compare the extension's counts (organic / sponsored / local) with what you see on the page.
2. Save the page (Ctrl+S → "Webpage, HTML only"), sanitize it with
   `npx tsx src/scripts/sanitizeSerpFixture.ts <file> <name> <search-url>`, correct the generated
   `.expected.json` by hand, and run `npm test` — see `apps/api/test/fixtures/serp/README.md`.
3. Fix `serpParser.ts` until the real fixture passes. Until at least a few real fixtures pass
   (desktop, mobile, with and without ads, with a local pack), treat parser output as unvalidated.
4. A capture with no results returns "no results found on the page — Google's layout may have
   changed"; ads with no label tied to them are reported as UNKNOWN in the capture warnings.

## Extension tokens

- Create, rotate and revoke in **Settings → Extension Tokens**. Rotate if a token may have leaked; the
  old token stops working at once.
- Expired/revoked tokens get 401 with the reason; the popup shows "Cannot reach the API" with it.
- 429 from the extension = per-token rate limit (`EXTENSION_*_PER_MINUTE`); 503 = Redis unreachable.

## Retention

- What is purged (finished campaigns only): raw ad HTML after `RETENTION_EVIDENCE_HTML_DAYS`; per-page
  crawl lists after `RETENTION_CRAWL_PAGES_DAYS`; older crawl rows (not the latest per lead) after
  `RETENTION_CRAWL_HISTORY_DAYS`. Never: leads, campaigns, sources, contacts, captures, ad metadata.
- Campaigns in DRAFT, SCRAPING, ENRICHING, QUALIFYING, GENERATING_EMAILS, SENDING or PAUSED are
  skipped entirely and counted as `protectedCampaigns`.
- Always dry-run first: `npm run retention` (or `POST /api/discovery/retention/run`), then `--apply`.
- Scheduled: set `RETENTION_ENABLED=true` (and `RETENTION_DRY_RUN=false` to actually purge), restart the
  worker. Setting `RETENTION_ENABLED=false` and restarting removes the schedule.
- Every run is recorded in `retention_runs` (settings, summary, error) and logged as
  `retention dry run` / `retention cleanup`. Re-running is safe: purged rows are skipped.

## Duplicates

- Lead → Discovery tab shows "Merged as a duplicate of …" or a **Possible duplicates** list (FLAGGED).
- FLAGGED pairs are not changed automatically; review them and block one lead if needed.
- `GET /api/discovery/campaigns/:id/identity-matches` lists all pairs.

## Common situations

| Symptom | Cause / action |
|---|---|
| Extension: "Cannot reach the API" | API not running, wrong URL, or wrong `ADMIN_API_TOKEN` |
| Extension: "No open Google Search campaigns" | Create a campaign with the Google Search lead source; captures only go to DRAFT / ENRICHING / PAUSED campaigns |
| 409 "campaign is QUALIFYING…" | Discovery is over for this run; use **Re-run**, which reopens it in DRAFT |
| 422 CAPTCHA | Solve it in the browser, then capture again |
| Few or no sponsored ads | Ads are targeted to the searcher's location; outside the US, US local ads rarely appear |
| Many "skipped" | Directory sites (Yelp, Angi, BBB…) and repeated domains are skipped on purpose |
| Crawl `BLOCKED_BY_ROBOTS` | The site disallows crawling, or its robots.txt returned 5xx/was unreachable (treated as disallow) |
| Crawl `FAILED` | Homepage unreachable, timed out or returned ≥400 |
| Lead disqualified after crawl | No public email found; qualification requires an email |
| Campaign stuck in ENRICHING | Worker not running, or a crawl job is retrying; check worker logs. Restarting the worker re-enqueues every `PENDING` lead |
| Emails "sent" but nothing arrived | Server `TEST_MODE=true` or the campaign is in TEST — sends are simulated (`TEST_SEND` events). Check the banner and the campaign's **Sending** badge |
| Leads fail with "Invalid API key (PROVIDER / model)" | AI provider key rejected. Fix it in Settings → AI Providers, then Retry the leads. Not retried automatically (it can't succeed) |
| Campaign finished with every lead failed at generation | Expected after a provider error: it completes as COMPLETED_WITH_WARNINGS instead of hanging |

## Recovery

- Worker restart: in-flight campaigns resume; `ENRICHING` re-enqueues crawls for `PENDING` leads.
- Re-crawl one lead: set its `scrape_status` back to `PENDING` while the campaign is `ENRICHING`
  (crawls skip leads that aren't `PENDING`).
- Pause/Resume work as for other campaigns.

## Rate limits and load

- One crawl per domain at a time (Redis lock `crawl-lock:<domain>`), `CRAWLER_DELAY_MS` between
  requests, robots `Crawl-delay` honoured up to 10s, `CRAWLER_MAX_PAGES_PER_DOMAIN` pages max.
- Overall parallelism = `CRAWLER_CONCURRENCY` × number of worker processes.
- Playwright: one shared browser, at most 2 pages at once, homepage only, only when plain HTML has
  under 300 characters of text.
