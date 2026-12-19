# Crawler Setup

## 1. Install and migrate

```powershell
cd C:\path\to\b2b-leadgen-pipeline
npm install
npm run build:shared
cd apps\api
npm run db:migrate          # applies all pending migrations (0013 discovery, 0014 security/identity/retention)
npm test                    # unit + integration tests (needs Postgres from apps/api/.env and Redis)
```

`npm test` runs integration tests against the database in `apps/api/.env` (they create and delete
their own rows) and Redis database 6. Set `SKIP_DB_TESTS=1` to run only the unit tests.

Playwright Chromium is only needed for the JS-rendering fallback. It is installed by the API
Dockerfile; locally run `npx playwright install chromium` if it is missing, or set
`CRAWLER_BROWSER_FALLBACK=false`.

## 2. Environment

Set these in `.env` **and** `apps/api/.env`:

| Variable | Default | Notes |
|---|---|---|
| `TEST_MODE` | `false` in code, `true` in `.env.example` | `true` = no email is ever sent (simulated), whatever the campaign says |
| `ADMIN_API_TOKEN` | — | Master server-to-server token. **Never** put it in the extension |
| `CRAWLER_USER_AGENT` | `LeadDiscoveryBot/1.0 (…)` | Product token used for robots.txt matching |
| `CRAWLER_MAX_DEPTH` | `2` | Link depth from the homepage |
| `CRAWLER_MAX_PAGES_PER_DOMAIN` | `8` | Pages per site |
| `CRAWLER_REQUEST_TIMEOUT_MS` | `15000` | Per request |
| `CRAWLER_MAX_HTML_BYTES` | `2000000` | Response size cap |
| `CRAWLER_DELAY_MS` | `1500` | Between requests to the same site (robots `Crawl-delay` can raise it, max 10s) |
| `CRAWLER_CONCURRENCY` | `5` | Sites crawled in parallel per worker |
| `CRAWLER_BROWSER_FALLBACK` | `true` | Render JS-only homepages with Playwright |
| `EXTENSION_CAPTURES_PER_MINUTE` | `30` | Per extension token |
| `EXTENSION_READS_PER_MINUTE` | `120` | Per extension token |
| `RETENTION_ENABLED` | `false` | Scheduled evidence cleanup on/off |
| `RETENTION_DRY_RUN` | `true` | Scheduled runs only count unless `false` |
| `RETENTION_INTERVAL_HOURS` | `24` | Schedule interval |
| `RETENTION_EVIDENCE_HTML_DAYS` | `90` | Raw ad HTML kept this long |
| `RETENTION_CRAWL_PAGES_DAYS` | `90` | Per-page crawl lists kept this long |
| `RETENTION_CRAWL_HISTORY_DAYS` | `180` | Older (non-latest) crawl rows kept this long |

No Google, Meta or other third-party credentials are needed.

## 3. Run

```powershell
cd apps\api; npm run dev        # API
cd apps\api; npm run worker     # worker (crawl queue, retention schedule)
cd apps\web; npx next dev -p 3000
```

Docker: `docker compose up -d --build`, then `docker compose run --rm api node dist/db/migrate.js`.

## 4. Chrome extension (scoped token)

1. Dashboard → **Settings → Extension Tokens** → **Create token** (choose an expiry). Copy the token
   (starts with `lgx_`) — it is shown once.
2. `chrome://extensions` → **Developer mode** → **Load unpacked** → select `apps/extension`.
   (If you loaded v1.0 before, click **Reload**.)
3. Extension icon → **Connection settings**: API URL (`http://localhost:4000`) and the extension
   token → **Save**. For a non-localhost API, Chrome asks for permission to reach it.

An extension token can only list capture-ready campaigns (`/api/ext/campaigns`) and submit captures
(`/api/ext/captures`). It cannot read leads, change campaigns, send email or manage tokens. Revoke or
rotate it on the same settings page; the extension stops working immediately with a revoked token.

## 5. First campaign

1. Dashboard → **New Campaign** → Lead Source **Google Search — Chrome extension + website crawler**.
   New campaigns always start in **TEST** sending mode.
2. In Chrome, search Google, e.g. `roofing contractor Dallas TX`. Open the extension, choose the
   campaign, click **Capture this Google page**. Repeat for more queries and page 2, 3, ….
3. Campaign → **Discovery** tab: captures, crawl progress, observed ads. Lead → **Discovery** tab:
   sources, ad evidence (with an HTML inspector), crawl pages and every extracted contact.
4. Press **Start**: crawling finishes, then qualification → email generation → sending
   (simulated while TEST).
5. Real sending needs both: server `TEST_MODE=false` (restart API + worker) **and** the campaign
   switched to LIVE via **Sending: TEST → Enable live…** with the phrase `SEND REAL EMAILS`.

## 6. Retention

```powershell
cd apps\api
npm run retention              # dry run: prints what would be purged
npm run retention -- --apply   # purge expired evidence now
```

Or via API: `POST /api/discovery/retention/run` (dry run) / `{ "apply": true }`. History:
`GET /api/discovery/retention/runs`. See `CRAWLER_OPERATIONS.md` for exactly what is purged.
