# Crawler Database

Migration: `apps/api/src/db/migrations/0013_discovery_engine.sql` (additive; registered in
`meta/_journal.json`). Apply with `npm run db:migrate` in `apps/api`.

## Changes to existing tables

| Table | Column | Default | Purpose |
|---|---|---|---|
| `campaigns` | `discovery_mode` | `'apify'` | `apify` or `search_capture` |
| `campaigns` | `require_website` | `true` | Stored for future website-less sources; search captures always have a website |

Existing columns reused: `leads.scrape_status` (`PENDING` → `SCRAPED`/`FAILED` = crawl state),
`leads.source = 'google_search'`, `leads.lead_sources` (one entry per capture), `campaigns.test_mode`,
`leads.is_test_send`.

## New tables

| Table | Rows | Key constraints |
|---|---|---|
| `discovery_captures` | One per captured results page | FK campaign (cascade), run (set null); **unique (campaign_id, content_hash)** — re-sending the same page is a no-op |
| `business_sources` | One per result observed on a page (organic or sponsored), with outcome CREATED/MERGED/SKIPPED and skip reason | FK capture (cascade), lead (set null); unique (capture_id, source_type, position) |
| `advertising_evidence` | One per ad unit observed | FK campaign, lead, capture; `status` VERIFIED/UNVERIFIED/NOT_FOUND/INACCESSIBLE; `verification_method`; trimmed ad HTML in `evidence_html`; `observed_at` |
| `website_crawls` | One per crawl attempt | FK lead (cascade); status RUNNING/COMPLETED/BLOCKED_BY_ROBOTS/FAILED; `pages` and `extracted` JSONB |
| `business_contacts` | Each email/phone/social found, with source page and method | FK lead (cascade), crawl (set null); **unique (lead_id, type, normalized)**; `verification_status` default UNVERIFIED |

Indexes: campaign and lead on every table; domain on `advertising_evidence` and `website_crawls`.

## Lifecycle and retention

- Deleting a campaign cascades to captures, sources, evidence, crawls and contacts.
- Evidence rows are historical observations and are never updated in place; repeated observations
  add new rows.
- Retention is implemented (migration 0014, see "Retention (implemented)" below); the scheduled job
  is off by default.

## Rollback

```sql
DROP TABLE IF EXISTS business_contacts, website_crawls, advertising_evidence, business_sources, discovery_captures;
ALTER TABLE campaigns DROP COLUMN IF EXISTS discovery_mode, DROP COLUMN IF EXISTS require_website;
```
Then remove the `0013_discovery_engine` entry from the journal and the `__drizzle_migrations` row.

---

## Migration 0014_security_identity_retention

| Change | Purpose |
|---|---|
| `extension_tokens` (unique `token_hash`) | Scoped, hashed extension tokens with expiry, revocation, rotation link |
| `campaigns.live_enabled_at`, `live_enabled_by` | Audit of TEST → LIVE switches |
| `leads.duplicate_of_lead_id` (FK leads, set null) | Lead merged into another by entity resolution |
| `lead_identity_matches` (unique `(lead_id, matched_lead_id)`) | MERGED / FLAGGED pairs with score and signals |
| `advertising_evidence.evidence_purged_at`, `website_crawls.pages_purged_at` | Retention markers (idempotency) |
| `business_sources.details` (JSONB) | Local-pack fields (phone, rating, reviews, cid) and display URLs |
| Indexes on `advertising_evidence.observed_at`, `website_crawls.started_at` | Retention scans |
| `retention_runs` | One row per cleanup run (dry/real, trigger, settings, summary, error) |

Rollback: drop `extension_tokens`, `lead_identity_matches`, `retention_runs`; drop the added columns.

Verified: all 15 migrations applied to an empty PostgreSQL 16 (Docker) and re-run as a no-op; the full
test suite passed on that fresh database and on the upgraded development database.

## Retention (implemented)

Only finished campaigns (COMPLETED, COMPLETED_WITH_WARNINGS, FAILED) are touched:
raw ad HTML is nulled after `RETENTION_EVIDENCE_HTML_DAYS` (row and metadata kept), per-page crawl
lists after `RETENTION_CRAWL_PAGES_DAYS` (`extracted` summary kept), and non-latest crawl rows are
deleted after `RETENTION_CRAWL_HISTORY_DAYS`. Leads, campaigns, sources, contacts and captures are
never deleted by retention.
