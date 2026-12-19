# Crawler Roadmap

Status as of 2026-12-17 (after the hardening pass). Statuses: COMPLETED · PARTIALLY COMPLETED ·
BLOCKED · NOT IMPLEMENTED. "Tested" means a test was actually executed and passed.

## Status

| Area | Status | Evidence |
|---|---|---|
| Scoped extension tokens (hash, scopes, expiry, revoke, rotate, rate limits, log redaction) | COMPLETED | 11 integration tests on real Postgres + Redis; end-to-end run with a real API (ext token → capture; ext token on `/api/campaigns` → 401; revoked → 401) |
| Extension v1.1 using `/api/ext/*` | PARTIALLY COMPLETED | Code updated, syntax-checked; **not clicked through in a real Chrome** |
| Extension Tokens settings page | PARTIALLY COMPLETED | Typecheck + production build; not clicked through |
| SERP parser: sponsored label per unit / region header, UNKNOWN when ambiguous, tracking-param stripping, redirect unwrapping, dedupe, mobile headings | COMPLETED (hand-built fixtures) | 15 parser tests |
| Local / map-pack parser | PARTIALLY COMPLETED | Tests on hand-built markup only |
| Real-world SERP validation | **BLOCKED — needs real captures** | Fixture workflow + test harness exist; 0 real captures |
| Directory list review | COMPLETED | Retailers (homedepot.com, lowes.com, apple.com, hometown.com) removed; subdomain-only matching tested |
| Crawler: visible-text extraction (no script/template emails, no glued text), about page, crashed crawl → FAILED | COMPLETED | Unit + local-HTTP integration tests (redirect, non-HTML, timeout, invalid URL, size cap, robots) |
| Entity resolution (confidence scoring, MERGE vs FLAG, concurrency-safe) | COMPLETED | 6 unit + 4 integration tests incl. concurrent resolution and concurrent captures |
| Concurrent capture fixes (run creation race, source-append race) | COMPLETED | Found by tests on a fresh DB; fixed; 3 repeated passes |
| Retention (dry run, protection, idempotency, schedule, script, API) | COMPLETED | Integration test; schedule registration not run with `RETENTION_ENABLED=true` |
| Lead Discovery tab (sources, ad evidence + safe HTML inspector, crawl, contacts, duplicates) | PARTIALLY COMPLETED | Typecheck + production build; not clicked through |
| TEST/LIVE: new campaigns TEST, typed confirmation, audit, PATCH can't flip, banner, badge | COMPLETED (API) / PARTIALLY (UI) | 4 integration tests; UI build only |
| AI errors: readable reason, no futile retries, campaign still advances | COMPLETED | Unit tests + end-to-end with the real (invalid) Anthropic key: 2 leads failed once each, campaign COMPLETED_WITH_WARNINGS in 2 s |
| Stage with no pending work advances (campaign stuck in SENDING) | COMPLETED | End-to-end: before fix stuck >190 s; after fix completed in 2 s |
| Stopped campaign stops sending queued jobs | COMPLETED (code) | Not covered by an automated test |
| Worker restart recovery | COMPLETED | End-to-end: capture + Start with no worker → new worker resumed, crawled, found email, completed |
| Fresh-database migrations (0000–0014) | COMPLETED | Empty PostgreSQL 16 in Docker: applied, re-run no-op, full suite passed |
| AI email generation with a valid key | **BLOCKED** | The Anthropic key in `.env` is invalid (401) |
| Lint | NOT IMPLEMENTED | No ESLint configuration exists in the repo |
| Optional sources (Places, Ads Transparency, Meta, Instagram, Overpass) | NOT IMPLEMENTED (evaluated) | `CRAWLER_RESEARCH.md` §5 |

## Known limitations

- Parser and local-pack parsing are unvalidated on real Google pages.
- Ads are targeted to the searcher's location; capturing from outside the US shows few US local ads.
- FLAGGED duplicates need manual review; there is no merge/unmerge button yet.
- Identity matching runs within one campaign run, not across campaigns.
- Rate limiting is a fixed window (bursts at window edges up to 2× the limit are possible).
- Emails remain `UNVERIFIED` (no deliverability check).
- Existing `UNVERIFIED` ad rows from before this pass mean the same as `UNKNOWN`.

## Next steps

1. Capture 5–10 real Google pages (desktop, mobile, with/without ads, with local pack), add them as
   reviewed fixtures, fix the parser until they pass.
2. Replace the invalid Anthropic key and run one small campaign end to end in TEST mode.
3. Click through the extension, Extension Tokens page, Lead Discovery tab and LIVE confirmation.
4. Add ESLint (`next lint` setup + a TypeScript config for the API).
5. Optional: OpenStreetMap Overpass as an automatic provider (self-hosted or paid instance).

## Lead Database status (2026-12-19)

| Area | Status | Evidence |
|---|---|---|
| Lead Database model + campaign link via existing `leads` rows (migration 0015) | COMPLETED | Fresh-DB migrations (16) + dev DB upgrade; integration tests |
| Source adapter architecture + Website list adapter | COMPLETED | Unit, integration, real API + worker run |
| OpenStreetMap/Overpass adapter | PARTIALLY COMPLETED | Mocked tests; **live check BLOCKED** (public server at capacity) |
| Brave Search adapter | PARTIALLY COMPLETED | Mocked tests; **live check BLOCKED** (needs SEARCH_PROVIDER_API_KEY) |
| Directory adapter framework | COMPLETED (framework) | Local fixture directory incl. robots.txt; no real directory configured |
| Instagram Business Discovery enrichment | PARTIALLY COMPLETED | Mocked tests; **live check BLOCKED** (needs Meta token) |
| Facebook / LinkedIn / YouTube / Google Places | NOT IMPLEMENTED | Need platform approval or keys (LEAD_DATABASE.md §2) |
| SSRF protection (fetch, redirects, DNS rebinding, browser) | COMPLETED | 8 tests + real run blocked 127.0.0.2 |
| Crawler: retry/backoff, canonical, contact/about probes, country-aware phones | COMPLETED | Unit + local HTTP tests; real crawl of sqlite.org |
| Email classification + DNS validation (no SMTP) | COMPLETED | Unit tests with a fake resolver; real-DNS path not exercised (no email on the real site) |
| Global dedupe (HIGH/MEDIUM/LOW, concurrency-safe) | COMPLETED | Unit + integration incl. 5 concurrent inserts |
| Lead scoring (configurable) + confidence | COMPLETED | Unit tests |
| Discovery jobs: lifecycle, queues, recovery, source isolation | COMPLETED | Integration tests + real BullMQ worker run |
| Add to Campaign (suppression, no duplicates, no sending, TEST default) | COMPLETED | Integration + real API run |
| Dashboard: overview, new discovery, jobs, job detail, leads database, sources | PARTIALLY COMPLETED | Typecheck + production build; **not clicked through in a browser** |

Next: point OVERPASS_API_URL at a self-hosted/paid Overpass and run one small job; add a Brave key;
click through the Lead Discovery pages; configure one directory after checking its terms; add a UI to
resolve FLAGGED duplicates.

## Custom Crawler + AI outreach + WhatsApp status (2026-12-19)

"Tested" = automated test executed and passed. Nothing below was sent to a real recipient.

| Area | Status | Evidence |
|---|---|---|
| Migration 0019 (channels, review, profiles, WhatsApp tables, consent) | COMPLETED | Fresh PostgreSQL 16: 20 migrations applied, re-run no-op; dev + Docker DB migrated |
| Custom Crawler page + job options (extraction toggles, contact-page discovery, AI classification) | PARTIALLY COMPLETED | API + build; toggles applied in enrich; AI classification not run against a live model |
| WhatsApp number extraction from `wa.me` links (with source page) | COMPLETED | Local HTTP crawl test; phone-only numbers not treated as WhatsApp |
| Leads Database: WhatsApp + campaign status columns, WhatsApp / category filters | COMPLETED (API) / PARTIALLY (UI) | Typecheck + production build; not clicked through |
| Multiple AI outreach profiles + incomplete-profile refusal | COMPLETED | Integration test via API |
| AI pitch generation (email + WhatsApp) with truthfulness checks | PARTIALLY COMPLETED | Unit + integration tests with a mocked AI provider; **not run against a live model** |
| Email review gate (approve / reject / edit / regenerate / bulk) | COMPLETED (API) / PARTIALLY (UI) | Integration tests (unapproved never queued; reject completes campaign) |
| Channel-aware pipeline (WhatsApp-only, multi-channel) | COMPLETED | Integration test: drafts queued for generation, no email jobs, campaign waits for review |
| Encrypted Baileys auth store | COMPLETED | Integration test: values encrypted, round trip incl. Buffers, delete/clear |
| Baileys session manager (lock, QR, open, 401 logout, send checks) | COMPLETED with a mocked socket; QR verified live | Integration test; Docker worker produced a real WhatsApp QR (QR_READY, 60 s) and the account was deleted; **scan / connected state / real send need the owner's phone** |
| Consent records, opt-in evidence, STOP opt-out, send-time re-check | COMPLETED | Integration tests |
| WhatsApp send queue (per account, idempotent, TEST simulation, no double send after crash) | COMPLETED with a fake provider | Integration tests |
| Cloud API provider + webhook (signature, verify handshake, statuses) | PARTIALLY COMPLETED | Signature/handshake/status tests; **no real Meta account used** |
| WhatsApp Integration page, Outreach tab, profile page, campaign form fields | PARTIALLY COMPLETED | Typecheck + production build; not clicked through |

Next: link a test WhatsApp number with the QR flow and send one approved message to your own
consenting number in LIVE mode; configure a Cloud API test number with an approved template; run one
profile-based campaign against a valid AI key.
