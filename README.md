# B2B Lead Generation & Outreach Pipeline

A resumable, batch-based pipeline that scrapes business leads through one or more Apify actors,
cleans and dedupes them, stores them in Postgres, analyzes each company's website for an outreach
opportunity, writes a personalized email per qualified lead with a configurable AI model, and sends
it over SMTP behind a rate-limited BullMQ job queue. A Next.js dashboard creates, drives and
monitors campaigns, and manages every integration (scrapers, AI providers, models, routing, local
AI, MCP servers, SMTP and admin users).

---

## Table of contents

1. [What's in the project](#whats-in-the-project)
2. [Architecture](#architecture)
3. [Dashboard pages](#dashboard-pages)
4. [Quick start (Windows, local)](#quick-start-windows-local)
5. [Running with Docker](#running-with-docker)
6. [Environment variables](#environment-variables)
7. [Database & migrations](#database--migrations)
8. [Redis](#redis)
9. [Development & production commands](#development--production-commands)
10. [Campaigns](#campaigns)
11. [Scrapers (lead sources)](#scrapers-lead-sources)
12. [AI providers, models & routing](#ai-providers-models--routing)
13. [Local AI (Ollama)](#local-ai-ollama)
14. [MCP servers](#mcp-servers)
    · [Discovery engine](#discovery-engine-google-search-capture--website-crawler)
    · [Lead Database](#lead-database-multi-source-discovery)
    · [Lead qualification](#lead-qualification-industry-business-type-country)
15. [Outreach profile & email generation](#outreach-profile--email-generation)
    · [AI outreach, review & WhatsApp](#ai-outreach-review--whatsapp)
16. [Email sending (SMTP)](#email-sending-smtp)
17. [Authentication & admin users](#authentication--admin-users)
18. [API reference](#api-reference)
19. [How resume works](#how-resume-works)
20. [Safety controls](#safety-controls)
21. [Deploying](#deploying)
22. [Known limitations](#known-limitations)

---

## What's in the project

| Area | What's built |
|---|---|
| **Campaigns** | Create / start / pause / resume / stop / delete, re-run with edited settings, top-up to the target lead count, per-run history, live logs, analytics |
| **Scraping** | Multiple Apify actors per campaign (Google Maps, Google Maps + Emails, Contact Discovery, Instagram profiles, any custom actor) with input templates, output field mapping, over-fetch and automatic top-up |
| **Qualification** | Website analysis (HTTP fetch, Playwright Chromium fallback for JS-only sites) plus AI lead analysis and scoring |
| **Email generation** | AI-written email per lead using the outreach profile, campaign strategy, tone and detail level; optional subject/body templates; validation before queueing |
| **AI** | 11 provider types (OpenAI, Anthropic, Google Gemini, DeepSeek, Groq, OpenRouter, Together, Mistral, xAI, Ollama, any OpenAI-compatible endpoint), model discovery, per-feature routing with fallback, usage log, encrypted API keys |
| **Local AI** | Ollama runtime management from the dashboard: status, pull/delete models, concurrency gate |
| **MCP** | Register MCP tool servers (HTTP, Streamable HTTP, SSE, STDIO), discover tools, set per-tool approval mode, invoke tools |
| **Sending** | SMTP with connection status, test email, daily cap, pacing, failure diagnostics (SMTP code/response), temporary-failure requeue script |
| **Compliance** | Unsubscribe link + `List-Unsubscribe` header, suppression list, manual block, duplicate-send protection, webhook event ingestion |
| **Auth** | Env-configured primary admin, additional admins registered from the dashboard (scrypt-hashed passwords), optional bearer API token |
| **Data** | CSV export (streamed) and CSV import that runs imported leads through the same pipeline |

---

## Architecture

```
apps/api            Express REST API + BullMQ workers (the actual pipeline)
  src/db            Drizzle schema, client, SQL migrations, migrate runner
  src/ai            Provider catalog, adapters, model registry, routing, usage log, key crypto, Ollama runtime
  src/mcp           MCP client (tool discovery + invocation)
  src/services      Apify/multi-scraper runner, website + AI qualifier, email generator/renderer,
                    campaign runs, lead events, outreach profile, scraper configs & presets
  src/email         SMTP provider, error diagnostics, send logic
  src/queues        Queue definitions + orchestrator (stage machine / resume logic)
  src/workers       One worker per pipeline stage + pause guard
  src/routes        REST routes (see API reference)
  src/scripts       Operational scripts (requeue temporary SMTP failures)
apps/web            Next.js 14 admin dashboard (App Router)
packages/shared     Enums, types and zod schemas shared by both apps
```

The pipeline has five stages, each its own BullMQ queue:

```
scrape → ingest → qualify → generate email → send
```

Three processes run in production: **API** (port 4000), **worker** (all queue consumers) and
**web** (port 3000). **All progress lives in Postgres, never in memory**, which is what makes the
pipeline resumable after a crash or redeploy.

### Database tables

| Table | Purpose |
|---|---|
| `campaigns` | Campaign settings, status, counters, scrape cursor, top-up tracking, current run |
| `campaign_runs` | One row per run (start / re-run) with a config snapshot and stats |
| `campaign_scraper_runs` | One row per scraper actor run within a campaign run |
| `leads` | Every lead: company data, sources, contact name, qualification, generated email, send status, failure stage and diagnostics |
| `lead_events` | Timeline of what happened to each lead (powers Live Activity and live logs) |
| `email_events` | Sent / opened / clicked / bounced / complained / replied / unsubscribed / failed |
| `suppression_entries` | Addresses and domains that must never be emailed again |
| `scraper_configs` | Apify actor configs, encrypted tokens, input template, output mapping, test status |
| `ai_provider_configs` | AI providers with encrypted keys, base URL, health status and diagnostics |
| `ai_models` | Models discovered per provider, enabled flag, availability |
| `ai_routing_configs` | Which model (plus optional fallback) handles each AI feature |
| `ai_usage_events` | Per-call AI usage log (feature, model, fallback used, outcome) |
| `mcp_servers`, `mcp_tools` | Registered MCP servers and their tools |
| `outreach_profiles` | Sender identity used in generated emails |
| `admin_users` | Admins registered from the dashboard |
| `discovery_captures`, `business_sources` | Captured Google result pages and every result observed on them |
| `advertising_evidence` | Google Sponsored ad observations (VERIFIED / UNVERIFIED) with the ad HTML as evidence |
| `website_crawls`, `business_contacts` | Website crawls and each extracted email/phone/social link with its source page (for campaign leads and Lead Database leads) |
| `business_leads` | The Lead Database: one row per discovered business, campaign-independent |
| `discovery_jobs`, `discovery_job_sources`, `discovery_results`, `discovery_sources` | Discovery jobs, per-source progress/cursors, every record a source returned, source registry |
| `business_lead_matches` | Medium-confidence duplicate pairs for review |

---

## Dashboard pages

| URL | Page |
|---|---|
| `/login` | Sign in |
| `/` | Dashboard overview: stats, SMTP status card with test-email send, recent leads, recent activity |
| `/campaigns` | Campaign list + create campaign |
| `/campaigns/[id]` | Campaign detail: progress, controls, runs, live logs, leads |
| `/campaigns/[id]/leads/[leadId]` | Lead detail: data, analysis, generated email, event timeline, actions |
| `/leads` | All leads across campaigns with filters |
| `/emails` | Email Activity: every email generated or sent and its outcome |
| `/activity` | Live Activity: follow each lead through every stage |
| `/settings` | General: outreach profile (with AI-generated bio) and server configuration |
| `/settings/ai` | AI Providers |
| `/settings/models` | Models discovered from providers; enable/disable and test |
| `/settings/local` | Local AI (Ollama) |
| `/settings/routing` | AI Routing per feature |
| `/settings/mcp` | MCP Servers |
| `/settings/scrapers` | Scrapers (Apify actors) |
| `/settings/smtp` | Email / SMTP |
| `/settings/admins` | Admin Users: list, register, remove |
| `/settings/extension` | Extension Tokens: create (shown once), rotate, revoke |
| `/discovery` | Lead Discovery overview |
| `/discovery/new` | New Discovery (industry, keywords, locations, sources, limits) |
| `/discovery/custom` | Custom Crawler: same engine plus name, main/additional keywords, multiple cities and extraction toggles (emails, phones, business info, social, contact pages, AI classification) |
| `/whatsapp` | WhatsApp Integration: accounts (Baileys QR / Cloud API), status, connect/reconnect/disconnect/remove session, consent records |
| `/settings/outreach-profiles` | AI Outreach Profiles (several): what you sell, value proposition, tone, CTA, WhatsApp intro |
| `/campaigns/[id]` → Outreach tab | Per-channel stats, review queue (preview, edit, regenerate, approve/reject, bulk), WhatsApp eligibility + queue |
| `/discovery/jobs`, `/discovery/jobs/[id]` | Discovery jobs with pause/resume/cancel/retry/delete |
| `/discovery/leads` | Leads Database: filters, selection, Add to Campaign, CSV, lead profile |
| `/discovery/sources` | Source status, enable/disable, directory configurations |

---

## Quick start (Windows, local)

Requires **Node.js 20+**, **PostgreSQL 14+** and **Redis 6+** running locally (or via Docker — see
next section).

```powershell
cd C:\path\to\b2b-leadgen-pipeline

# 1. install dependencies (npm workspaces, from the repo root)
npm install

# 2. build the shared package (api and web import from its dist/)
npm run build:shared

# 3. env files: root .env, a copy for the api, and the web's .env.local
copy .env.example .env          # then edit it
copy .env apps\api\.env

# 4. run migrations
cd apps\api
npm run db:migrate
```

Then run the three processes, each in its own terminal:

```powershell
# terminal 1 — API (port 4000)
cd apps\api; npm run dev

# terminal 2 — worker (required: without it campaigns never progress)
cd apps\api; npm run worker

# terminal 3 — dashboard (port 3000)
cd apps\web; npx next dev -p 3000
```

Open http://localhost:3000 and sign in with `ADMIN_USERNAME` / `ADMIN_PASSWORD`.

> **Windows notes**
> - The web app's `npm run dev` / `npm start` scripts use bash syntax (`${WEB_PORT:-3000}`), which
>   `cmd.exe` doesn't expand. Use `npx next dev -p 3000` / `npx next start -p 3000` instead.
> - The root `prisma:migrate` / `prisma:generate` scripts are leftovers; the project uses Drizzle.
>   Use `npm run db:migrate` in `apps/api`.
> - The API reads `apps/api/.env`. After changing `.env`, update that copy too and restart both the
>   API and the worker.

---

## Running with Docker

`docker-compose.yml` defines **postgres** (host port 15432), **redis** (host port 16379),
**ollama** (127.0.0.1:11434), **api** (4000), **worker** and **web** (3000). A `.dockerignore`
keeps `node_modules`, `.next`, `dist` and all `.env` files out of the build context, so secrets
are never baked into images — compose passes `.env` at runtime via `env_file`.

```powershell
# build and start everything
docker compose up -d --build

# or skip the (large) Ollama image if you don't need local AI
docker compose up -d --build --no-deps postgres redis api worker web

# run migrations (first time, and whenever a new migration is added)
docker compose run --rm api node dist/db/migrate.js
docker compose restart api worker
```

Useful commands:

```powershell
docker compose ps                     # status
docker compose logs -f api worker     # live logs
docker compose restart api worker     # after editing .env
docker compose up -d --build          # after code changes
docker compose down                   # stop (data kept)
docker compose down -v                # stop AND delete Postgres/Redis/Ollama data
```

Notes:
- Ports 3000 and 4000 must be free — stop any `npm run dev` processes first.
- The Docker database is separate from a native local Postgres; it starts empty.
- `NEXT_PUBLIC_API_BASE_URL` is inlined into the web build. Set it in `.env` to the URL the
  **browser** uses, then rebuild: `docker compose up -d --build web`.
- For an NVIDIA GPU, install the NVIDIA Container Toolkit and uncomment the `deploy:` block under
  `ollama` in `docker-compose.yml`.

---

## Environment variables

Copy `.env.example` → `.env`. Never commit real values.

### Core infrastructure

| Variable | Default | Purpose |
|---|---|---|
| `DATABASE_URL` | — (required) | Postgres connection string |
| `REDIS_URL` | `redis://localhost:6379` | Redis (BullMQ) |
| `API_PORT` | `4000` | API port |
| `WEB_PORT` | `3000` | Dashboard port |
| `APP_BASE_URL` | `http://localhost:4000` | Public API URL; used to build unsubscribe links |
| `NEXT_PUBLIC_API_BASE_URL` | `http://localhost:4000` | API URL the browser uses. Inlined at `next build` time. |

### Scraping (Apify)

| Variable | Default | Purpose |
|---|---|---|
| `APIFY_API_TOKEN` | — | Default Apify token (a scraper config can store its own encrypted token instead) |
| `APIFY_ACTOR_ID` | `compass/crawler-google-places` | Default actor |
| `SCRAPER_CONFIG_ENCRYPTION_KEY` | — | Required to save encrypted tokens on scraper configs |
| `MAX_CONCURRENT_SCRAPERS` | `3` | Actor runs in parallel per campaign |
| `SCRAPE_OVERFETCH_PERCENT` | `25` | Extra results requested to absorb duplicates/unusable rows |
| `SCRAPE_OVERFETCH_MIN` | `10` | Minimum extra results |
| `SCRAPE_OVERFETCH_MAX_EXTRA` | `100` | Maximum extra results |
| `SCRAPE_TOP_UP_MAX_ATTEMPTS` | `4` | Automatic follow-up scrapes when unique leads fall short of the target |

### AI

| Variable | Default | Purpose |
|---|---|---|
| `AI_CONFIG_ENCRYPTION_KEY` | — | **Required** to store/read AI provider API keys. 32 bytes, e.g. `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` |
| `ANTHROPIC_API_KEY` / `ANTHROPIC_MODEL` / `ANTHROPIC_WORKSPACE_ID` | — / `claude-sonnet-4-5-20250929` / — | Legacy env-based Anthropic config. Providers are now managed in **Settings → AI Providers**. |
| `OLLAMA_BASE_URL` | `http://ollama:11434` | Default base URL for a new Ollama provider (`http://localhost:11434` when running natively) |
| `LOCAL_LLM_TIMEOUT_MS` | `180000` | Per-request timeout for local models |
| `LOCAL_LLM_MAX_CONCURRENCY` | `2` | Concurrent local inference calls |
| `LOCAL_LLM_NUM_CTX` | `4096` | Context window passed to Ollama |
| `LOCAL_LLM_NUM_THREAD` | `0` | CPU threads (0 = Ollama default) |
| `LOCAL_LLM_KEEP_ALIVE` | `10m` | How long Ollama keeps a model loaded |

### Email sending

| Variable | Default | Purpose |
|---|---|---|
| `EMAIL_PROVIDER` | `smtp` | Only `smtp` is supported by the current provider factory |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` / `SMTP_PASS` / `SMTP_SECURE` | — / `587` / — / — / `false` | SMTP connection. For Gmail: `smtp.gmail.com`, port 587, an **App Password** |
| `EMAIL_FROM_NAME` | `Outreach` | Sender display name |
| `EMAIL_FROM_ADDRESS` | — | Sending address |
| `EMAIL_REPLY_TO` | — | Reply-to |
| `SENDER_NAME` | falls back to `EMAIL_FROM_NAME` | Name used to sign emails; also shown as the env admin's display name |
| `SENDER_PHYSICAL_ADDRESS` | — | Physical address in the footer (CAN-SPAM) |
| `EMAIL_API_KEY`, `SES_REGION`, `MAILGUN_DOMAIN` | — | Reserved for the SES/SendGrid/Mailgun/Resend adapters, which are present in `src/email/providers` but not wired into the factory |
| `SMTP_TEMP_RETRY_DELAY_MS` | `1800000` | Delay used by the temporary-failure requeue script |

### Batching, concurrency and rate limits

| Variable | Default | Purpose |
|---|---|---|
| `INGEST_BATCH_SIZE` | `200` | Apify dataset page size per ingest job |
| `QUALIFY_CONCURRENCY` | `15` | Parallel website analyses |
| `EMAIL_GEN_CONCURRENCY` | `5` | Parallel email-generation calls |
| `EMAIL_BATCH_SIZE` | `25` | Send concurrency / rate-limiter window |
| `EMAIL_SEND_DELAY_MS` | `2000` | Pacing between sends |
| `MAX_EMAILS_PER_DAY` | `250` | Hard daily cap (Redis counter); over-cap jobs reschedule to the next UTC day |

### WhatsApp

| Variable | Default | Meaning |
|---|---|---|
| `WHATSAPP_ENABLED` | `true` | Start the WhatsApp runtime in the worker (nothing connects until you press Connect) |
| `WHATSAPP_ALLOW_BAILEYS` | `true` | Allow Baileys (unofficial) accounts; `false` = Cloud API only |
| `WHATSAPP_SEND_PER_MINUTE` | `6` | Fixed per-account send rate |
| `WHATSAPP_MAX_PER_DAY` | `100` | Per-account daily cap |
| `WHATSAPP_WARMUP` | `true` | Lower daily caps for a newly linked number (10 → 25 → 50 over 14 days) |
| `WHATSAPP_RECIPIENT_COOLDOWN_DAYS` | `7` | Don't message a number again until it replies (0 = off) |
| `WHATSAPP_SEND_WINDOW` | `09:00-20:00` | Recipient-local sending hours (empty = any time) |
| `WHATSAPP_SEND_TIMEZONE` | `UTC` | Time zone used when the recipient's country is unknown |
| `WHATSAPP_MAX_CONSECUTIVE_FAILURES` | `3` | Pause the account after this many failed sends in a row |
| `WHATSAPP_MAX_OPTOUT_RATE` | `0.05` | Pause the account when 24 h opt-outs reach this share of sends |
| `WHATSAPP_LOG_LEVEL` | `warn` | Baileys log level (keep ≥ warn) |
| `WHATSAPP_CLOUD_API_VERSION` / `WHATSAPP_CLOUD_API_BASE` | `v21.0` / graph.facebook.com | Cloud API endpoint |

`AI_CONFIG_ENCRYPTION_KEY` is required for WhatsApp: sessions and Cloud API tokens are only stored encrypted.

### Authentication

| Variable | Default | Purpose |
|---|---|---|
| `ADMIN_USERNAME` | `admin` | Primary admin login |
| `ADMIN_PASSWORD` | `change-me` | **Change before deploying** |
| `SESSION_SECRET` | `change-me-too` | Signs the session cookie and unsubscribe tokens. Rotating it invalidates existing unsubscribe links. |
| `ADMIN_API_TOKEN` | — | Optional master bearer token for server-to-server / curl access (not for the extension) |

Discovery, crawler, retention and extension rate-limit variables (`CRAWLER_*`, `RETENTION_*`,
`EXTENSION_*_PER_MINUTE`, `TEST_MODE`) are listed in [docs/CRAWLER_SETUP.md](docs/CRAWLER_SETUP.md).

---

## Database & migrations

Any PostgreSQL 14+ works. Migrations are SQL files in `apps/api/src/db/migrations/`, tracked by
Drizzle's migrator (safe to re-run).

```powershell
cd apps\api
npm run db:migrate              # apply pending migrations (dev, via tsx)
node dist/db/migrate.js         # same, after `npm run build` (production)
npx drizzle-kit generate        # create a migration after editing src/db/schema.ts
npx drizzle-kit studio          # browse the database
```

Migration history:

| File | Change |
|---|---|
| `0000_nasty_shockwave` | Base schema: campaigns, leads, suppression, email events |
| `0001_live_lead_events` | `lead_events` timeline |
| `0002_email_diagnostics` | Email error, error code, SMTP response, failed-at on leads |
| `0003_scraper_configs` | Scraper configurations |
| `0004_ai_providers` | AI provider configs, usage log, per-stage lead failure tracking |
| `0005_ai_provider_diagnostics` | Richer provider health statuses and diagnostics |
| `0006_ai_registry_and_mcp` | Multi-provider registry, models, per-feature routing, MCP servers/tools |
| `0006_multi_scraper_campaigns` | Multiple scrapers per campaign, lead limit mode, lead sources |
| `0007_campaign_runs` | Campaign runs, description, keywords, templates, sender name |
| `0008_outreach_profile_and_email_metadata` | Outreach profile, strategy/tone/detail settings |
| `0010_lead_contact_name` | Lead contact name, `EMAIL_VALIDATION_FAILED` stage |
| `0011_scrape_top_up_tracking` | Top-up attempts and last unique count |
| `0012_admin_users` | Dashboard-registered admins |
| `0013_discovery_engine` | Campaign discovery mode, captures, sources, ad evidence, crawls, contacts |
| `0014_security_identity_retention` | Extension tokens, LIVE-mode audit columns, duplicate links + identity matches, retention markers and runs, local-pack details |
| `0015_lead_database_discovery_jobs` | Lead Database, discovery jobs/sources/results, duplicate matches; `leads.business_lead_id`; contact/crawl tables reusable for Lead Database rows |
| `0016_app_settings` | Runtime settings set from the dashboard (TEST_MODE switch) |
| `0017_discovery_job_events` | Live log of each discovery job (events shown on the job page) |
| `0018_keyword_discovery` | Keyword engine: job `min_relevance`/`expand_links`, result relevance + reasons, lead `site_text`, full-text `search_vector` |
| `0020_lead_qualification` | Per job result: `lead_status`, business category/label, industry, business-type confidence, country status/confidence, contact quality, source reliability, full `qualification` JSON; lead `classification`; contact `email_category` + `evidence` |
| `0021_campaign_discovery_link` | `discovery_jobs.campaign_id` / `campaign_run_id`: a Lead Database campaign's own discovery job |
| `0022_whatsapp_guardrails` | `whatsapp_accounts.sending_paused_at` / `sending_paused_reason` (circuit breaker) |
| `0019_outreach_channels_whatsapp` | Campaign channel / approval / WhatsApp account / AI profile; multiple AI outreach profiles; email review columns; WhatsApp numbers + AI classification on leads; Custom Crawler job options; `whatsapp_accounts`, encrypted `whatsapp_auth_state`, `outreach_messages`, `message_delivery_events`, `contact_consent_records` |

---

## Redis

BullMQ needs Redis 6+. Set `REDIS_URL` (use `rediss://` for TLS-managed Redis). The connection
sets `maxRetriesPerRequest: null` as BullMQ requires (`apps/api/src/lib/redis.ts`) — don't override.

---

## Development & production commands

```powershell
# development (hot reload)
cd apps\api; npm run dev          # API
cd apps\api; npm run worker       # worker
cd apps\web; npx next dev -p 3000 # dashboard

# type-check
cd apps\api; npx tsc --noEmit
cd apps\web; npx tsc --noEmit

# production build
npm ci
npm run build:shared
npm run build -w apps/api                         # → apps/api/dist
npm run build -w apps/web                         # set NEXT_PUBLIC_API_BASE_URL first

# production start
cd apps\api; node dist/db/migrate.js
cd apps\api; npm start                            # node dist/server.js
cd apps\api; npm run start:worker                 # node dist/worker.js
cd apps\web; npx next start -p 3000

# requeue leads that failed with a temporary SMTP error (e.g. 421)
cd apps\api; npx tsx src/scripts/requeueTemporarySmtpFailures.ts
```

Set `NODE_ENV=production` so logs are JSON. You can run several worker processes against the same
Redis; jobs are idempotent.

Health check: `GET http://localhost:4000/health` → `{"ok":true,"testMode":true,"emailProvider":"test-mode (no sends)"}`
(with `TEST_MODE=false`: `"emailProvider":"smtp"`).

---

## Campaigns

### Settings

| Field | Notes |
|---|---|
| Name, description | Description can be AI-generated (`POST /api/campaigns/generate-description`) |
| Industry, location, search keywords | Fed into scraper input templates |
| Target lead count | Number of unique leads to collect |
| Scrapers + lead limit mode | One or more scraper configs; `total_campaign` (target shared across scrapers) or `limit_per_scraper` |
| Outreach strategy | `auto`, `website_redesign`, `conversion_optimization`, `website_modernization`, `mobile_ux`, `performance`, `technical_issues`, `custom` (with custom pitch) |
| Email tone | `professional`, `consultative`, `friendly_professional`, `direct`, `custom` |
| Email detail level | `concise`, `standard`, `detailed` |
| Subject / body template, sender name | Optional overrides |

### Lifecycle

Statuses: `DRAFT → SCRAPING → ENRICHING → QUALIFYING → GENERATING_EMAILS → SENDING → COMPLETED`,
plus `PAUSED`, `COMPLETED_WITH_WARNINGS` and `FAILED`.

- **Start / Pause / Resume / Stop / Delete** from the dashboard or API.
- **Runs:** each start or re-run creates a `campaign_runs` row with a snapshot of the settings, so
  results from different runs stay separate. `POST /:id/rerun` optionally accepts edited settings.
- **Top-up:** if a finished run has fewer leads than the target, `POST /:id/top-up` scrapes only the
  shortfall. The scraper also tops up automatically up to `SCRAPE_TOP_UP_MAX_ATTEMPTS` times.
- **Live logs:** `GET /:id/live-logs?campaignRunId=…` returns leads, lead events and scraper runs
  for the Live Activity view.
- **Per-lead actions:** analyze, generate email, send email, retry, block.
- **Sending mode (TEST / LIVE):** a real email is sent only when the server-wide TEST_MODE is off
  **and** the campaign is LIVE. Otherwise sends are simulated (lead `SENT`, `is_test_send = true`,
  `TEST_SEND` event).
  - Server-wide switch: **Settings → Email sending mode** (`GET/PUT /api/settings/sending-mode`). Turning it
    off needs the typed phrase `SEND REAL EMAILS` and lists campaigns that are already LIVE; turning it on is
    one click. Who/when is recorded. Until it is set in the dashboard, `TEST_MODE` from `.env` is used.
    The worker picks up a change within ~2 seconds (no restart).
  - Per campaign: every new campaign starts in TEST; **Sending: TEST → Enable live…** on the campaign page
    (typed `SEND REAL EMAILS`, audited). PATCH can't change it. A banner shows while TEST_MODE is on.
- **Discovery mode:** `apify` (Apify scrapers) or `search_capture` (Google pages captured with the
  Chrome extension + custom website crawler) — see
  [Discovery engine](#discovery-engine-google-search-capture--website-crawler).

### Via the API

```bash
API=http://localhost:4000
curl -c cookies.txt -X POST $API/auth/login -H 'Content-Type: application/json' \
  -d '{"username":"admin","password":"YOUR_PASSWORD"}'

curl -b cookies.txt -X POST $API/api/campaigns -H 'Content-Type: application/json' \
  -d '{"name":"Texas Roofing","industry":"Roofing Companies","location":"Texas, USA","targetLeadCount":20}'

curl -b cookies.txt -X POST $API/api/campaigns/<ID>/start
curl -b cookies.txt $API/api/campaigns/<ID>
curl -b cookies.txt -X POST $API/api/campaigns/<ID>/pause    # or resume / stop / rerun / top-up
```

With `ADMIN_API_TOKEN` set, skip login and send `-H "Authorization: Bearer $ADMIN_API_TOKEN"`.

### CSV

```bash
curl -b cookies.txt "$API/api/campaigns/<ID>/export.csv" -o leads.csv
curl -b cookies.txt -X POST "$API/api/campaigns/<ID>/import-csv" -F "file=@my-leads.csv"
```

Imported leads use fuzzy header mapping, go through the same cleaning/dedupe, skip domains already
in the database, and enter the same qualify → generate → send pipeline.

---

## Scrapers (lead sources)

Managed in **Settings → Scrapers**. Each config is an Apify actor with:

- **Preset:** Google Maps / Places, Google Maps + Emails, Contact Discovery, Instagram Profile
  Scraper, or Custom Apify Actor.
- **Input template** with placeholders `{{businessType}}`, `{{location}}`, `{{limit}}`.
- **Output mapping** from actor fields to lead fields (`companyName`, `website`, `email`, `phone`,
  `address`, `city`, `state`, `country`, `category`, `rating`, `reviews`, social links, closed flags…).
- **Encrypted API token** (or fall back to `APIFY_API_TOKEN`), **test**, **activate/disable**, and
  actor search (`GET /api/scrapers/actors/search`).

During a campaign the multi-scraper runner starts up to `MAX_CONCURRENT_SCRAPERS` actors, over-fetches
to absorb duplicates, records each actor run in `campaign_scraper_runs`, and keeps every source that
found a lead in `leads.lead_sources`.

---

## AI providers, models & routing

- **Settings → AI Providers:** add a provider (OpenAI, Anthropic, Google Gemini, DeepSeek, Groq,
  OpenRouter, Together AI, Mistral, xAI, Ollama, Custom OpenAI-Compatible), test the connection, and
  see a diagnosed status (`CONNECTED`, `AUTH_ERROR`, `INSUFFICIENT_CREDITS`, `MODEL_NOT_FOUND`,
  `RATE_LIMIT`, `WORKSPACE_ERROR`, `CONFIG_REQUIRED`, `PERMISSION_ERROR`, …). API keys are encrypted
  with `AI_CONFIG_ENCRYPTION_KEY` and never returned to the browser.
- **Settings → Models:** models discovered from each provider (refreshable); enable the ones the
  workspace may use, test one or all.
- **Settings → AI Routing:** pick the model for each feature — `LEAD_ANALYSIS`,
  `LEAD_QUALIFICATION`, `EMAIL_GENERATION`, `LEAD_SCORING`, `GENERAL_AI` — with an optional fallback
  that's tried only on provider-availability failures.
- Every call is written to `ai_usage_events` (`GET /api/ai/usage`), including whether a fallback
  was used.

---

## Local AI (Ollama)

**Model downloads and file location (Settings → Local AI).**

- **Downloads run on the server.** **Pull Model** starts the download on the API server, so closing the page or losing the browser connection does not stop it.
- **What the Downloads section shows:** overall and per-layer progress, MB downloaded, speed, time left, the attempt number and a download log with **Copy logs**.
- **Retries:** network errors and stalled connections are retried automatically, up to 5 attempts with backoff. Ollama keeps the layers it already downloaded, so a retry continues where it stopped.
- **Model file location:** each installed model shows its weights file (for example `/root/.ollama/models/blobs/sha256-…`). The **Model file location** card shows the folder in the container, the Docker volume (`<project>_ollama_data`) and the Windows Docker Desktop path (`\\wsl.localhost\docker-desktop\mnt\docker-desktop-disk\data\docker\volumes\<volume>\_data\models`). If your folder is elsewhere, set `OLLAMA_MODELS_HOST_PATH` to show it instead.
- **Endpoints:** `POST /api/local/models/pull` (returns 202), `GET /api/local/pulls`, `POST /api/local/pulls/:id/cancel`, `POST /api/local/pulls/:id/retry`, `DELETE /api/local/pulls/:id`.
- **History limit:** the download history is kept in the API's memory (the last 20 finished downloads) and is cleared when the API restarts.

**Settings → Local AI** manages an Ollama runtime: health status, installed models, pull and delete.
Inference runs through a concurrency gate (`LOCAL_LLM_MAX_CONCURRENCY`) with the timeout, context
and keep-alive settings above. Add an **Ollama** provider in AI Providers to route features to a
local model — no API key and no data leaving the machine. In Docker the API reaches it at
`http://ollama:11434`; natively use `http://localhost:11434`.

---

## MCP servers

**Settings → MCP Servers** registers Model Context Protocol servers over HTTP, Streamable HTTP, SSE
or STDIO. You can test a server, discover its tools, set each tool's approval mode (`AUTO`,
`REQUIRE_APPROVAL`, `DISABLED`, individually or in bulk) and invoke a tool manually. The pipeline
stages don't call MCP tools automatically yet.

---

## Lead Database (multi-source discovery)

A campaign-independent database of businesses, filled by discovery jobs and reviewed before anything
goes into a campaign. Full details: [docs/LEAD_DATABASE.md](docs/LEAD_DATABASE.md).

1. **Lead Discovery → New Discovery**: industry/category/keywords, one or more locations (any country),
   sources, target count, minimum score, crawl depth and pages per site.
2. Sources run independently (a failing or unconfigured one is skipped with a warning):
   **Website list** (seed URLs, no credentials), **OpenStreetMap/Overpass** (no key; use your own Overpass
   instance for regular jobs), **Brave Search API** (`SEARCH_PROVIDER=brave` + key), configurable
   **business directories**, and **Instagram Business Discovery** enrichment (Meta token).
3. Each business website is crawled (SSRF-protected, robots.txt, limits), contacts are extracted with
   their source pages, emails are validated by DNS (never SMTP), duplicates are merged (HIGH) or flagged
   (MEDIUM), and every lead gets a 0–100 quality score and a separate confidence.
4. **Leads Database**: filter, inspect the evidence, select (or "select all matching"), **Add to Campaign**.
   Leads become normal campaign leads; nothing is sent. Use the campaign Lead Source **Lead Database** so
   Start skips scraping. TEST/LIVE, suppression and the AI email flow are the existing ones.

Not yet verified live: Overpass (public server was at capacity), Brave (no key), Instagram (no token);
Facebook/LinkedIn/YouTube/Google Places are not implemented. See the roadmap.

### Lead Database campaigns run Lead Discovery automatically

A campaign with Lead Source **Lead Database** and no hand-picked leads starts a Lead Discovery job when you press **Start**.
The job uses the campaign's industry, keywords and location, and the sources OpenStreetMap, Brave (if configured), Wikipedia and Our index.

- **Which leads are added:** each lead the job marks QUALIFIED or PARTIALLY_ENRICHED is added to the campaign at once (Leads tab). It still needs a usable, non-suppressed email; otherwise it is logged as skipped.
- **Business types:** an industry such as "Roofing Contractors" asks for contractors only, so manufacturers and distributors are left out.
- **Waiting and finishing:** the campaign stays in ENRICHING while the job runs. When the target is reached the job is cancelled and the campaign moves on to qualification. Sending still follows the campaign's TEST/LIVE mode and approval settings.
- **Pause, Resume, Stop and Delete** on the campaign also pause, resume or cancel its discovery job.
- **Logs:** the Overview and Live Activity tabs show the job's counters and its live log. **Copy logs** copies the whole job log, and the activity panel's **Copy logs** copies the campaign's activity.
- **Endpoint:** `GET /api/campaigns/:id/discovery-jobs`.
- **Manual leads:** leads added by hand from Leads Database are used as they are; no new search is run.

### Lead qualification (industry, business type, country)

Every discovered business is classified before it counts as a lead
(`apps/api/src/modules/leadDatabase/classification/`):

| Step | What happens |
|---|---|
| Search plan | Industries with a taxonomy (roofing, plumbing, HVAC) get specific, business-type-aware queries using the selected state/city ("residential roofing contractor Arkansas, USA", "roofing supply company USA"). Wikipedia searches only company articles (`hastemplate:"Infobox company"`). Other industries use the keyword expansion. |
| Search metadata | Each result keeps its title, URL, snippet, query, rank and — for Wikipedia/Wikidata — description, intro, "instance of" and "industry". The searched location and category are **never** copied onto a result. |
| Pre-qualification | Obviously unrelated results (government, universities, sports, hotels, transport, retail, automotive, …) and results whose description shows no industry evidence are rejected **before crawling**, with the reason in the live log. Uncertain ones are crawled. |
| Classification | Two separate scores: **industry relevance** (0–100) and **business type** (contractor / supplier / manufacturer / related / unrelated) with its own confidence. Generic words (contractor, service, repair, installation, estimate, book) never prove an industry; "Red Roof Inn" or a stadium's "retractable roof" are not roofing. |
| Country | Evidence-based: company address (schema.org or a postal address on any page), encyclopedic HQ, phone country, country domain. `CONFIRMED` / `LIKELY` / `UNKNOWN` / `MISMATCH`; mentioning a country is never enough; multi-location companies are not rejected for also operating elsewhere. |
| Contacts | Emails are kept only when they belong to the business (own or matching domain, or the single inbox on its contact page); staff-directory pages contribute only general inboxes; every email stores category (GENERAL, SALES, SUPPORT, DEPARTMENT, PERSONAL, FREEMAIL, EXTERNAL), source page, page title, method and reason. MX validity is never shown as mailbox deliverability. |
| Decision | `QUALIFIED`, `PARTIALLY_ENRICHED` (e.g. phone only), `CONTACT_MISSING`, `CRAWL_FAILED` (relevant from search evidence but the site could not be read), `NEEDS_REVIEW` (uncertain), `REJECTED` — with five separate scores (industry, type, geography, contact quality, source reliability) and the reasons. A phone number or a US address never qualifies a business by itself. |

**Choosing business types** (New Discovery → Qualification): all businesses in the industry (default),
contractors only, contractors + suppliers, suppliers + manufacturers, or all incl. associations/software.
"Qualify at relevance" (default 60) and "Reject below" (the job's min relevance, default 40) are
configurable; "Require a confirmed country" makes a phone-only match go to review.

**Re-check leads** on a job page (or `POST /api/lead-database/jobs/:id/requalify`) re-classifies a job's
leads with the current rules from stored data — no crawling, nothing sent.

Add an industry by adding an entry to `classification/taxonomy.ts` (core terms, false friends, type
terms, search phrasings); industries without an entry are built from the job's own keywords.

---

## Discovery engine (Google Search capture + website crawler)

A second lead source next to Apify, with no Google Cloud or other paid API:

1. Create a campaign with Lead Source **Google Search — Chrome extension + website crawler**.
2. Search Google in your own Chrome and click **Capture this Google page** in the extension
   (`apps/extension`; load it unpacked from `chrome://extensions`; it authenticates with a scoped
   extension token from **Settings → Extension Tokens**, never the master `ADMIN_API_TOKEN`).
3. The API separates **organic results**, **Sponsored ads** and **local / map-pack places**. An ad is
   VERIFIED only when Google's "Sponsored" label belongs to that ad unit (or heads its ad block);
   otherwise it is UNKNOWN. Tracking parameters are stripped; directory sites (Yelp, Angi, BBB…) skipped.
4. Each business website is crawled by our own crawler (robots.txt respected, up to 8 pages, contact and
   about pages first) to find public emails, phones (E.164), social profiles and schema.org data —
   from visible text only, never scripts.
5. The same business on two domains is detected by confidence scoring: strong matches are merged
   (never emailed twice), uncertain ones are flagged for review.
6. **Start** → crawling finishes → the normal qualification, AI email and sending pipeline runs.

The campaign's **Discovery** tab shows captures, crawl progress and observed advertisers; each lead's
**Discovery** tab shows why it was found, the ad evidence (with a safe HTML inspector), crawl pages,
every extracted contact with its source page, and possible duplicates. Raw evidence can be purged on a
schedule (off by default; dry run first: `cd apps/api && npm run retention`).

Tests: `cd apps/api && npm test` (unit + integration on the Postgres in `apps/api/.env` and Redis db 6;
`SKIP_DB_TESTS=1` for unit only). Real-world parser validation is **pending** until real captures are
added (`apps/api/test/fixtures/serp/README.md`). Details:
[setup](docs/CRAWLER_SETUP.md) · [architecture](docs/CRAWLER_ARCHITECTURE.md) ·
[database](docs/CRAWLER_DATABASE.md) · [API](docs/CRAWLER_API.md) ·
[operations](docs/CRAWLER_OPERATIONS.md) · [research](docs/CRAWLER_RESEARCH.md) ·
[roadmap](docs/CRAWLER_ROADMAP.md) · [audit](docs/CRAWLER_PROJECT_AUDIT.md).

---

## Outreach profile & email generation

**Settings → General** holds the outreach profile used to write every email: full name, job title,
company, sender/reply-to email, phone, portfolio/website/GitHub/LinkedIn/Behance/Dribbble/booking
links, location, bio (AI-generated on request), default CTA, signature and physical address.

The generate worker combines the profile, the lead's website analysis, the campaign's strategy,
tone, detail level and templates, and the lead's contact name (greeting falls back to
"Hi {Company} team,"). Generated emails are validated; a lead that fails is marked with failure
stage `EMAIL_VALIDATION_FAILED` or `AI_EMAIL_GENERATION_FAILED` and can be retried.

---

## AI outreach, review & WhatsApp

**Nothing is ever sent by adding leads to a campaign.** Messages are generated, reviewed and then
sent by the campaign's own flow; WhatsApp messages additionally need a recorded opt-in.

### AI outreach profiles (Settings → AI Outreach Profiles)

One profile per offer: company, what you do, products/services, ideal customer, target industries,
value proposition, tone, length, call to action, email signature, WhatsApp introduction. A campaign
picks a profile (or uses the default). The AI writes each message from the profile plus facts from
the lead's own website (description, site text). Generation is **refused** while the profile is
missing company name, what you do, services or value proposition. Every draft is checked and
regenerated once if it claims a prior conversation/relationship, contains placeholders, or mentions
an email address or site that is neither yours nor the lead's.

### Campaign channels and review

`channel` = `EMAIL` (default, unchanged behaviour), `WHATSAPP` or `MULTI_CHANNEL`. With
**Review every generated email** (`requireApproval`) emails wait as READY + PENDING until approved in
the campaign's **Outreach** tab (preview, edit, regenerate, approve, reject, bulk / approve all).
Approving while the campaign is SENDING queues the email immediately; rejected emails are never sent
and no longer hold the campaign open. The send worker re-checks the approval before every send.
Email opt-outs, suppression, bounces and complaints are applied as before.

### WhatsApp

- **Providers.** `BAILEYS` (unofficial linked device, QR scan) and `CLOUD_API` (official WhatsApp
  Business Cloud API; template messages; webhook `/webhooks/whatsapp` verified with the app secret).
  Baileys is convenient but unofficial — numbers that send unwanted messages get banned. Use the Cloud
  API for production; set `WHATSAPP_ALLOW_BAILEYS=false` to disable Baileys.
- **Sessions.** Baileys credentials and Signal keys are stored per key in `whatsapp_auth_state`,
  AES-256-GCM encrypted with `AI_CONFIG_ENCRYPTION_KEY` (writes are transactional). No session files
  on disk, nothing secret is sent to the browser or logged. The QR code is kept in Redis for 60 s and
  served only to signed-in admins.
- **One socket per number.** Sockets live in the worker. A Redis lock (heartbeat-renewed) makes sure
  only one worker opens a number. Connect/Disconnect/Remove are signalled over Redis pub/sub; the
  worker also reconciles every 30 s with each account's desired state, so a restarted worker
  reconnects linked accounts by itself.
- **Disconnects.** 401 logged out → keys deleted, status LOGGED_OUT; 403 / 411 / 440 → stop with an
  error; 515 → reconnect at once; others → backoff 1 s → 30 s (8 attempts); an unscanned QR stops
  instead of looping. Shutdown closes sockets without logging out.
- **Who can be messaged.** A number is a WhatsApp number only if the business published it as a
  `wa.me` / `api.whatsapp.com` link (the crawler records the page). Before sending, Baileys checks the
  number is on WhatsApp. A message is queued and sent only when the latest
  `contact_consent_records` entry for the number is `OPTED_IN` (opt-in requires a source and
  evidence). Inbound `STOP` / `unsubscribe` replies record an opt-out and cancel pending messages.
- **Sending.** Drafts are always reviewed. `POST /api/campaigns/:id/outreach/whatsapp/send` (with
  `{"confirm":true}`) queues approved, consented messages on the account's own durable BullMQ queue
  (`whatsapp-send-<accountId>`, concurrency 1, fixed `WHATSAPP_SEND_PER_MINUTE`, daily cap
  `WHATSAPP_MAX_PER_DAY`, 6 retries with backoff). The job id is the message id; a message found
  mid-send after a crash is failed rather than sent twice. In campaign TEST mode sends are simulated
  (`TEST_SENT`). `SENT` means accepted by WhatsApp; `DELIVERED` / `READ` come only from receipts
  (Baileys) or webhooks (Cloud API). Every change is logged in `message_delivery_events`.
- **Sending guardrails** (`apps/api/src/modules/whatsapp/guardrails.ts`). They keep volume low and
  stop early. They cannot guarantee that a Baileys number is never restricted; the Cloud API is the
  supported route for volume.
  - **Warm-up.** A newly linked number may send 10/day until day 3, 25/day until day 7 and 50/day
    until day 14. After that the cap is `WHATSAPP_MAX_PER_DAY`. Turn this off with
    `WHATSAPP_WARMUP=false`.
  - **No repeats.** A number that got a message in the last `WHATSAPP_RECIPIENT_COOLDOWN_DAYS` (7) days
    and has not replied is not messaged again; that message is marked `FAILED` with the reason.
  - **Local hours.** Messages go out only within `WHATSAPP_SEND_WINDOW` (`09:00-20:00`, empty = any
    time), in the time zone of the recipient's country; outside it they are deferred.
  - **Circuit breaker.** The account's sending is paused, and the reason is shown on the WhatsApp page,
    in any of these cases:
    - `WHATSAPP_MAX_CONSECUTIVE_FAILURES` (3) sends fail in a row;
    - opt-outs in 24 h reach `WHATSAPP_MAX_OPTOUT_RATE` (5%) of sends, with at least 3 opt-outs;
    - WhatsApp refuses the number (403).

    Queued messages wait until an admin presses **Resume sending**
    (`POST /api/whatsapp/accounts/:id/resume-sending`).
  - **Content.** Messages with link shorteners, more than 2 links, mostly CAPITALS or over 1500
    characters are blocked. Every message carries the "Reply STOP" line.
- No anti-ban tricks: no random delays, no typing simulation, no rotation, no message spinning, no
  contact scraping through WhatsApp.

### Custom Crawler (Lead Discovery → Custom Crawler)

The keyword engine with its own name, main + additional keywords, several locations, sources, depth,
pages per site, minimum score and toggles: extract emails / phones / business info / social profiles,
discover contact pages, AI business classification (`business_leads.ai_classification`, from the
site's own text). Progress is shown on the job page (pipeline + live log, polled every 2 s) with
Pause / Resume / Cancel / Retry failed / View results. The Leads Database has WhatsApp and campaign
status columns and WhatsApp / category filters.

---

## Email sending (SMTP)

- **SMTP status** is shown in the sidebar and on the dashboard/SMTP page (`GET /api/smtp/status`),
  with a **Send Test Email** action (`POST /api/smtp/test`).
- Sends are paced (`EMAIL_SEND_DELAY_MS`), batched (`EMAIL_BATCH_SIZE`) and capped per day
  (`MAX_EMAILS_PER_DAY`).
- Failures store the error, error code, raw SMTP response and time on the lead (failure stage
  `SMTP_SEND_FAILED`). Temporary failures (e.g. `421`) are detected and can be requeued with the
  script in [Development & production commands](#development--production-commands).
- Hosts such as Render block outbound SMTP ports; use a VPS/Docker host or an HTTP email API there.

---

## Authentication & admin users

- **Primary admin** comes from `ADMIN_USERNAME` / `ADMIN_PASSWORD` in `.env` (default
  `admin` / `change-me` — change it).
- **Additional admins** are registered in **Settings → Admin Users** by a signed-in admin. There is
  no public sign-up. Usernames are 3–64 characters (letters, numbers, `. _ @ -`), passwords at least
  8 characters, stored as scrypt hashes in `admin_users`. An admin can't delete their own account;
  a deleted admin loses access on their next request.
- Login (`POST /auth/login`) sets a signed, httpOnly session cookie (7 days). Every `/api/*` admin
  route needs that cookie or `Authorization: Bearer $ADMIN_API_TOKEN` (master token, compared in
  constant time).
- **Chrome extension tokens** (Settings → Extension Tokens): `lgx_…` tokens with scopes, expiry
  (default 90 days), revoke and rotate; only their SHA-256 hash is stored and the raw token is shown
  once. They work **only** on `/api/ext/*` (list capture-ready campaigns, submit captures), are
  rate-limited per token, and are refused by every admin route. The master token is refused on
  `/api/ext/*`. Never put `ADMIN_API_TOKEN` in the extension.
- Logs redact authorization headers, cookies, tokens, API keys and passwords.
- Public routes: `POST /auth/login`, `GET /unsubscribe/:token`, `POST /webhooks/email/:provider`.

---

## API reference

All `/api/*` routes require auth.

| Prefix | Routes |
|---|---|
| `/auth` | `POST /login`, `POST /logout`, `GET /me` |
| `/api/campaigns` | `GET /`, `POST /`, `GET /analytics`, `POST /generate-description`, `GET/PATCH/DELETE /:id`, `POST /:id/start\|pause\|resume\|stop\|rerun\|top-up`, `GET /:id/runs`, `GET /:id/runs/:runId`, `GET /:id/live-logs`, `GET/POST /:campaignId/leads` |
| `/api` (CSV) | `GET /campaigns/:id/export.csv`, `POST /campaigns/:id/import-csv` |
| `/api/leads` | `GET /`, `GET /:id`, `GET /:id/events`, `POST /:id/analyze\|generate-email\|send-email\|retry\|block` |
| `/api/scrapers` | `GET /`, `POST /`, `GET /actors/search`, `PATCH/DELETE /:id`, `POST /:id/test\|activate\|disable` |
| `/api/ai` | `GET /catalog`, `GET/POST /providers`, `PATCH/DELETE /providers/:id`, `POST /providers/:id/test\|activate\|models/refresh`, `GET /models`, `PATCH /models/:id`, `POST /models/:id/test`, `POST /models/test-all`, `GET /routing`, `PUT /routing/:feature`, `GET /usage` |
| `/api/local` | `GET /status`, `GET /models`, `POST /models/pull`, `DELETE /models/:model` |
| `/api/mcp` | `GET/POST /servers`, `PATCH/DELETE /servers/:id`, `POST /servers/:id/test`, `GET /servers/:id/tools`, `POST /servers/:id/tools/bulk`, `PATCH /tools/:id`, `POST /tools/:id/invoke` |
| `/api/outreach-profile` | `GET /`, `PUT /`, `POST /generate-bio`, `GET/POST /profiles`, `PUT/DELETE /profiles/:id` |
| `/api/campaigns/:id/outreach` | `GET /stats`, `GET /review`, `POST /review` (approve/reject, ids or `allPending`), `PATCH /email/:leadId`, `PATCH /whatsapp/:messageId`, `POST /regenerate`, `GET /whatsapp/eligibility`, `POST /whatsapp/generate`, `POST /whatsapp/send` (`{"confirm":true}`) |
| `/api/whatsapp` | `GET /status`, `GET/POST /accounts`, `GET/PATCH/DELETE /accounts/:id`, `GET /accounts/:id/qr`, `POST /accounts/:id/connect\|reconnect\|disconnect\|remove-session`, `GET/POST /consent`, `GET /consent/:phone/history` |
| `/api/smtp` | `GET /status`, `POST /test` |
| `/api/stats` | `GET /overview` |
| `/api/admin-users` | `GET /`, `POST /`, `DELETE /:id` |
| `/api/discovery` | `POST /captures`, `GET /captures`, `GET /campaigns/:id/summary`, `GET /campaigns/:id/advertisers`, `GET /campaigns/:id/identity-matches`, `GET /leads/:id/evidence`, `GET /evidence/ads/:id`, `GET /retention/runs`, `POST /retention/run`, `GET /providers` |
| `/api/extension-tokens` | `GET /`, `POST /`, `POST /:id/revoke`, `POST /:id/rotate` |
| `/api/campaigns` (mode) | `POST /:id/live-mode` (`{"confirm":"SEND REAL EMAILS"}`), `POST /:id/test-mode` |
| `/api/ext` (extension token only) | `GET /whoami`, `GET /campaigns`, `POST /captures` |
| `/api/lead-database` | `GET /overview`, `GET /leads`, `GET /leads/ids`, `GET /leads/export.csv`, `GET/PATCH /leads/:id`, `POST /leads/add-to-campaign`, `POST/GET /jobs`, `GET /jobs/:id`, `GET /jobs/:id/events` (live log), `POST /jobs/:id/pause\|resume\|cancel\|retry`, `DELETE /jobs/:id`, `GET /sources`, `PATCH /sources/:id`, `PUT /sources/directories`, `DELETE /sources/directories/:slug` |
| public | `GET /health`, `GET /unsubscribe/:token`, `POST /webhooks/email/:provider`, `GET/POST /webhooks/whatsapp` (Cloud API; POST is HMAC-verified) |

---

## How resume works

Every stage's worker only acts on **what the database says needs doing right now**.
`enqueueCurrentStage()` in `apps/api/src/queues/orchestrator.ts` reads a campaign's status and its
leads' state and enqueues exactly the outstanding work. The same function backs **start**,
**resume** and **crash recovery** (`resumeAllInFlightCampaigns()` at worker boot), so there's no
separate resume path to drift out of sync.

After a crash at 640/1000 leads, restarting the worker:

- resumes Apify dataset ingestion from `campaigns.scrape_ingest_cursor`
- re-enqueues only leads still `PENDING`/`ANALYZING` in qualification
- re-enqueues only qualified leads whose email is still `NOT_READY`
- re-enqueues only leads whose email is `READY`/`QUEUED`/`SENDING`
- leaves finished leads untouched

Pausing sets `campaigns.status = 'PAUSED'`; in-flight jobs see it (pause guard) and reschedule
themselves 15 seconds later instead of working, so pause takes effect immediately.

Retries: jobs run with `attempts: 3` and exponential backoff (5s base). When attempts run out, the
lead (or campaign) is marked `FAILED` with the failing stage (`SCRAPING_FAILED`,
`EMAIL_DISCOVERY_FAILED`, `AI_ANALYSIS_FAILED`, `AI_EMAIL_GENERATION_FAILED`,
`EMAIL_VALIDATION_FAILED`, `SMTP_SEND_FAILED`) and error message, and shown in the dashboard with a
**Retry** action. Leads are never silently dropped.

---

## Safety controls

- Every email carries sender identification, the physical address, a reply-to and a working
  unsubscribe link (plus a `List-Unsubscribe` header).
- `GET /unsubscribe/:token` uses an HMAC-signed token, sets `unsubscribe_status = true` and adds a
  suppression entry; that address and domain are checked before **every** send.
- **Block** (dashboard / `POST /api/leads/:id/block`) does the same manually.
- **Duplicate-send protection:** a lead isn't sent if any other lead with the same email or domain,
  in any campaign, is already `SENT`.
- **Crash-window guard:** before sending, the worker checks `email_events` for an existing send
  record and reconciles instead of re-sending.
- `POST /webhooks/email/:provider` ingests bounce / complaint / open / click / reply events;
  bounces and complaints auto-suppress the address.

---

## Deploying

Whatever the platform: one Postgres, one Redis, and three processes (API, worker, web). The worker
is not optional.

**VPS with Docker Compose** — see [Running with Docker](#running-with-docker). Put Nginx or Caddy in
front for TLS and point `APP_BASE_URL` / `NEXT_PUBLIC_API_BASE_URL` at your real domains.

**Railway / Render** — create Postgres and Redis, then three services from the repo:

- `api`: build `npm ci && npm run build:shared && npm run build -w apps/api`, start
  `cd apps/api && node dist/server.js`, pre-deploy `cd apps/api && node dist/db/migrate.js`
- `worker` (Render: Background Worker): same build, start `cd apps/api && node dist/worker.js`
- `web`: build `npm ci && npm run build:shared && npm run build -w apps/web`, start
  `cd apps/web && npx next start -p $PORT`

Set `API_PORT=$PORT` on the API. Render blocks outbound SMTP, so sending won't work there.

### Checklist

- [ ] `ADMIN_PASSWORD`, `SESSION_SECRET`, `AI_CONFIG_ENCRYPTION_KEY`, `SCRAPER_CONFIG_ENCRYPTION_KEY` set to strong values
- [ ] Migrations run before the API/worker start
- [ ] Worker running (logs show `workers started`)
- [ ] `APP_BASE_URL` publicly reachable so unsubscribe links work
- [ ] SMTP verified with **Send Test Email**; SPF/DKIM/DMARC set up on the sending domain
- [ ] Webhook signature verification implemented before exposing `/webhooks/email/:provider`
- [ ] First campaign small (≈20 leads) to check real data before scaling

---

## Known limitations

- **Google Search capture is manual.** Automated Google searching gets an immediate CAPTCHA and is
  not implemented (no evasion). The SERP parser hasn't been checked against a real captured page
  yet — see `docs/CRAWLER_OPERATIONS.md`.
- **No lint setup.** There is no ESLint configuration; `next build` type-checks the web app and
  `tsc` the API.
- **SMTP only.** SES/SendGrid/Mailgun/Resend adapter files exist but the provider factory accepts
  only `EMAIL_PROVIDER=smtp`.
- **Webhook signature verification isn't implemented.** Anyone who knows the URL could post fake
  events — add your provider's verification before exposing it.
- **MCP tools aren't used by the pipeline yet** — they can be registered, configured and invoked
  manually.
- **Admin roles:** every admin has full access; there are no permission levels.
- **Scale:** reaching 1000+ unique businesses depends on the actor and the location actually having
  that many matches. Top-up retries are capped; a campaign can finish with fewer leads than requested.
- **Drizzle, not Prisma:** chosen because Prisma's engine download wasn't reachable in the original
  build environment; the root `prisma:*` scripts are unused leftovers.
