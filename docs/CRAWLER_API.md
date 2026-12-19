# Crawler API

All routes are under `/api/discovery` and require the existing auth: the dashboard session cookie or
`Authorization: Bearer $ADMIN_API_TOKEN` (used by the Chrome extension). Errors are
`{ "error": string }` with an HTTP status; validation errors add `details`.

## POST /captures

Body (max 8 MB; this route has its own JSON limit):

```json
{
  "campaignId": "string",
  "pageUrl": "https://www.google.com/search?q=…",
  "query": "optional; defaults to the q parameter",
  "html": "<html>…full page…</html>",
  "capturedAt": "optional ISO datetime"
}
```

Responses:

| Status | When |
|---|---|
| 201 | Ingested |
| 200 | Same page already captured for this campaign (`duplicate: true`) |
| 400 | Invalid body |
| 404 | Campaign not found |
| 409 | Campaign isn't `search_capture`, or isn't in DRAFT/ENRICHING/PAUSED |
| 422 | The page is Google's CAPTCHA page |

```json
{
  "captureId": "…", "duplicate": false, "query": "roofing contractor dallas",
  "organic": 9, "sponsored": 3, "verifiedAdvertisers": 3,
  "leadsCreated": 7, "leadsMerged": 1, "skipped": 4, "warnings": []
}
```

## GET /captures?campaignId=…

Latest 200 captures: query, counts, warning, `capturedAt`.

## GET /campaigns/:id/summary

Current-run totals: captures, organic, sponsored, skipped, merged, leads, `crawlPending`, `crawled`,
`crawlFailed`, `withEmail`, `withPhone`, `verifiedAdvertisers` (distinct domains), `adObservations`.

## GET /campaigns/:id/advertisers

Ad observations (latest 500) with status, advertiser, headline, description, URLs, domain, query,
verification method and `observedAt`.

## GET /leads/:id/evidence

`{ sources, advertising, crawls, contacts }` for one lead — every observation, ad record, crawl
(pages + extracted data) and contact with its source page and extraction method.

## GET /providers

Lists `google_search_extension`, `website_crawler`, `apify` with `available`/`automatic` flags and
the global `testMode`.

## Related changes

- `POST/PATCH /api/campaigns` and `POST /api/campaigns/:id/rerun` accept `discoveryMode`
  (`apify` | `search_capture`) and `requireWebsite`.
- `GET /health` now returns `testMode`.

---

## Extension API — `/api/ext` (extension token only)

`Authorization: Bearer lgx_…`. The master token and dashboard sessions are refused here (401).
Errors: 401 `extension token required` / `invalid extension token` / `extension token expired` /
`extension token revoked`; 403 `token lacks scope …`; 429 with `Retry-After`; 503 if the rate
limiter's Redis is unavailable.

| Route | Scope | Limit | Returns |
|---|---|---|---|
| `GET /api/ext/whoami` | `discovery:campaigns:read` | reads/min | `{ name, scopes, expiresAt }` |
| `GET /api/ext/campaigns` | `discovery:campaigns:read` | reads/min | `{ campaigns: [{ id, name, status, targetLeadCount }] }` — search-capture campaigns in DRAFT/ENRICHING/PAUSED |
| `POST /api/ext/captures` | `discovery:capture` | captures/min | Same body and response as `POST /api/discovery/captures` (now also `local`) |

## Extension token management — `/api/extension-tokens` (admin)

| Route | Body | Returns |
|---|---|---|
| `GET /` | — | `{ tokens: [...] }` without hashes or raw tokens; `status` ACTIVE/EXPIRED/REVOKED |
| `POST /` | `{ name, expiresInDays? (1–365, default 90) }` | 201 `{ token, record }` — raw token shown once |
| `POST /:id/revoke` | — | `{ record }` |
| `POST /:id/rotate` | `{ expiresInDays? }` | 201 `{ token, record }`; old token revoked (409 if already revoked) |

## New admin discovery routes

| Route | Notes |
|---|---|
| `GET /api/discovery/leads/:id/evidence` | Now also `lead`, capture `query/pageUrl/capturedAt` per source, `details`, `hasEvidenceHtml`, `evidencePurgedAt`, `identityMatches`, `relatedLeads` |
| `GET /api/discovery/evidence/ads/:id` | Raw ad HTML as a JSON string, `Content-Security-Policy: default-src 'none'`; the UI shows it as text |
| `GET /api/discovery/campaigns/:id/identity-matches` | MERGED/FLAGGED pairs |
| `GET /api/discovery/retention/runs` | Last 50 runs + current settings |
| `POST /api/discovery/retention/run` | Dry run; `{ "apply": true }` purges |

## Campaign sending mode

| Route | Body | Notes |
|---|---|---|
| `POST /api/campaigns/:id/live-mode` | `{ "confirm": "SEND REAL EMAILS" }` | 400 without the exact phrase; returns `effectiveTestMode` |
| `POST /api/campaigns/:id/test-mode` | — | Always allowed |
