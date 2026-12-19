# Crawler Research

What was tested or decided about each lead source, and why the first implementation looks the way it
does. Only statements marked **Verified** were checked during this work; everything else is an open
question, not a finding.

Last updated: 2026-12-17.

---

## 1. Constraints set by the project owner

- **No Google Cloud services** (no Places API, no Custom Search JSON API).
- Leads should be **US businesses**.
- The preferred idea was "open Chrome, search Google, collect businesses".

## 2. Automated Google Search in a browser

**Verified — not viable without evasion.** One search (`roofing contractor Dallas TX`, `hl=en&gl=us`)
was run through Playwright twice from the development machine:

| Mode | Result |
|---|---|
| Headless Chromium | Redirected to `https://www.google.com/sorry/index…` (CAPTCHA, "unusual traffic") on the first request |
| Visible window, installed Chrome (`channel: "chrome"`) | Same `/sorry/` CAPTCHA page on the first request |

Getting past this would require CAPTCHA solving, stealth/fingerprint patching or rotating proxies. That
is anti-bot evasion, which the project rules forbid, so automated Google searching was **not built**.

## 3. Chosen approach: Chrome extension capture

The person searches Google normally in their own Chrome. A small extension (`apps/extension`) sends
the page they are looking at (HTML + URL) to the API, which parses it server-side.

| Aspect | Notes |
|---|---|
| Access | No automation of Google; a human performs every search |
| Blocking | None observed for normal manual browsing |
| Cost | Free |
| Data | Organic results (title, URL, display URL, snippet) and ad units (advertiser, headline, description, display URL, landing URL) |
| Sponsored evidence | Only units inside Google's ad regions (`#tads`, `#tadsb`, `#bottomads`) can be ads. A unit is **VERIFIED** when a "Sponsored"/"Ad" label sits inside the unit itself (`serp_ad_unit_label`) or is a region header that belongs to no other unit (`serp_ad_region_header_label`); the exact label text is stored in `verification_method`. Otherwise it is **UNKNOWN**. A label inside one ad never verifies its neighbour; ad-tracking URLs alone never make a result an ad. The ad block's HTML is stored as evidence. (Rows written before 2026-12-17 may say `UNVERIFIED`, which means the same as UNKNOWN.) |
| Point in time | An observation proves an ad was shown to this searcher at that moment, not that it is running now |
| Geography | Google localizes results and ads to the **searcher's location**. Organic results for a query naming a US city are mostly US businesses, but **sponsored ads are targeted by location, so searching from outside the US will show few or no US local ads.** |
| Scale | Bounded by how many pages a person captures (≈10 results each) |
| Fragility | Google changes markup often. Parsing relies on long-standing hooks (`#rso`, `a > h3`, `#tads`, `[data-text-ad]`, `[role=heading]`) and runs on the server, so fixes don't need an extension update |
| Terms | Google's Terms of Service restrict automated access and scraping. This flow automates nothing on Google's side, but the owner should review the terms for their use |

**Real-world validation: PENDING.** A fixture workflow now exists (`apps/api/test/fixtures/serp/README.md`,
`src/scripts/sanitizeSerpFixture.ts`, `test/discovery/realSerp.test.ts`), but no real capture has been
added yet. Until then the parser is tested only against hand-built pages that mimic these hooks, not
against a real captured Google page (Google blocked automated access to obtain one). **The first real
capture must be checked** — see `CRAWLER_OPERATIONS.md`.

## 4. Custom website crawler

Fully under our control. Implemented with native `fetch` (streamed, size-capped), Cheerio for parsing,
Playwright only as a fallback for JavaScript-built homepages, Redis for per-domain locks.

Rules followed:
- robots.txt per RFC 9309 (product-token group over `*`, longest match, Allow wins ties, `Crawl-delay`
  honoured up to 10s; 4xx → allowed, 5xx/unreachable → disallow all).
- Same site only; no query strings (avoids faceted/calendar URL explosions); file, login, cart, tag
  and date-archive URLs skipped; depth and page caps; delay between requests; one crawl per domain at
  a time across workers.
- No CAPTCHA, login-wall or anti-bot circumvention. A descriptive user agent is sent.
- Extracted emails stay `UNVERIFIED`; nothing is assumed deliverable.

## 5. Optional sources — evaluation (2026-12-17)

Desk research from web searches. Items marked *unconfirmed* came from third-party pages or
conflicting docs and must be checked in the official documentation before building anything.
Nothing in this section is implemented.

| Source | Official access | Credentials / restrictions | Fit with this pipeline | Verdict |
|---|---|---|---|---|
| **Google Places API (New)** | Yes — Text Search (New), Place Details. Every request needs a field mask; billing is per SKU and a mask spanning SKUs bills at the highest one (asking for `displayName` moves Text Search from the IDs-only SKU to Pro). | Google Cloud project with billing. Caching/storage limits are in the Maps Platform Terms (License Restrictions) — not confirmed in this research. | Good fit as an automatic provider (name, website, phone). | **Excluded by the owner** (no Google Cloud). |
| **Google Ads Transparency Center** | No official bulk API found. A BigQuery public dataset `google_ads_transparency_center` (`creative_stats`, `removed_creative_stats`) is referenced, but users report access-denied errors — *availability unconfirmed*. Scraping the website is not an authorized interface. | BigQuery would require Google Cloud. | Would give advertiser-level evidence, if the dataset is accessible. | **Not feasible now** (Google Cloud + unconfirmed access). |
| **Meta Ad Library API** (`ads_archive`) | Yes. Covers political/electoral/social-issue ads worldwide, and **all ad types only when delivered to the EU** (and the UK, reportedly from mid-2025 — *unconfirmed*). Ordinary US commercial ads are **not** covered. Meta stopped EU political ads from October 2025. | Identity confirmation (facebook.com/ID), Meta developer app, access token; rate-limited (error 613). | Weak for US SMB leads: cannot confirm that a US business runs Meta ads. | **Not recommended** for this US-focused use case. |
| **Instagram Business Discovery** | Yes — `GET /<your IG user id>?fields=business_discovery.username(<name>)`. Looks up **one known username** at a time; no keyword or location search. Only Business/Creator accounts; age-gated accounts are not returned. | Your own Instagram professional account linked to a Facebook Page, a Meta app and token. Rate pool documented inconsistently (*unconfirmed*). | Enrichment only: could fill bio/website/follower data for Instagram links the crawler already found. Cannot discover new businesses. | **Possible later** as an enrichment step. |
| **OpenStreetMap Overpass** | Yes, free public instances. Public policy (wiki): about 10,000 queries/day and under 1 GB/day per IP, no parallel scripts, HTTP 429 when limited. Commercial use should use a self-hosted or paid Overpass server. | None for the public instance; data is ODbL (attribution / share-alike obligations — *not researched here*). | Good fit as an automatic provider: businesses with `website=`/`phone=` tags by area and category. Coverage of US small businesses is uneven. | **Recommended next** if a free automatic source is wanted (self-host or paid instance for regular use). |

Sources: [Meta ads_archive reference](https://developers.facebook.com/docs/graph-api/reference/ads_archive/),
[Meta Ad Library tools](https://transparency.meta.com/en-us/researchtools/ad-library-tools),
[Meta: ending EU political ads](https://about.fb.com/news/2025/07/ending-political-electoral),
[Meta Ad Library API guide (third party)](https://www.shortsintel.com/guides/meta-ad-library-api),
[Google Cloud community: Transparency Center table access](https://www.googlecloudcommunity.com/gc/Data-Analytics/Querying-public-google-ads-transparency-center-table-doesn-t/m-p/856073),
[Google Developers forum: same issue](https://discuss.google.dev/t/querying-public-google-ads-transparency-center-table-doesnt-show-all-the-needed-data/177804),
[Places (New) SKU details](https://developers.google.com/maps/billing-and-pricing/sku-details/places),
[Text Search (New)](https://developers.google.com/maps/documentation/places/web-service/text-search),
[Places usage and billing](https://developers.google.com/maps/documentation/places/web-service/usage-and-billing),
[Instagram Business Discovery](https://developers.facebook.com/docs/instagram-platform/instagram-api-with-facebook-login/business-discovery),
[Graph API rate limits](https://developers.facebook.com/docs/graph-api/overview/rate-limiting/),
[Overpass API (OSM wiki)](https://wiki.openstreetmap.org/wiki/Overpass_API),
[Overpass API user's manual](https://dev.overpass-api.de/overpass-doc/en/preface/commons.html).

## 6. Local / map pack

Implemented as a separate parser (`parseLocal` in `serpParser.ts`) keyed on Google's `data-cid`
place attribute, with the organic and sponsored parsers unchanged. It extracts only what is printed
in the captured page: place name, a website only from an explicit "Website" link, a phone only when a
valid number is visible, rating and review count. Places with no website link are recorded and
skipped (the crawler needs a site). It works on the regular results page — no different capture
format is needed — but **has only been tested on hand-built markup**; the separate Google Maps
interface (google.com/maps) is not supported.

## 7. Sources not researched in the first phase

These were in the original brief but are out of scope for the owner's chosen approach (no Google
Cloud, manual capture first). No claims are made about them here.

| Source | Status |
|---|---|
| Google Places API | Excluded by the owner (Google Cloud) |
| Google Custom Search / programmatic Google Search | Excluded by the owner (Google Cloud) |
| Google Ads Transparency Center | Not researched yet |
| Meta Ad Library API | Not researched yet; needs a Meta app and identity verification |
| Instagram / Facebook business discovery | Not researched yet; needs Meta app permissions |
| Third-party SERP APIs (e.g. Serper, SerpApi) | Offered as an option, not chosen |
| OpenStreetMap Overpass | Offered as an option, not chosen |
| Apify (existing) | Kept as the legacy discovery mode |

## 8. WhatsApp providers (2026-12-19)

- **Baileys** (npm `baileys` 7.2.4, WhiskeySockets monorepo; protobufs in `protococktail`): a
  reverse-engineered WhatsApp Web client. Its documentation says it is not affiliated with WhatsApp,
  that the maintainers do not condone bulk or unwanted messaging, and that such use gets numbers
  banned. It recommends a database-backed auth store in production (not `useMultiFileAuthState`),
  one socket per number, saving `creds.update`, and handling `DisconnectReason` codes. Implemented
  that way; it is opt-in per account and can be disabled (`WHATSAPP_ALLOW_BAILEYS=false`).
- **WhatsApp Business Cloud API** (official): business-initiated messages need an approved template;
  free-form text only inside the 24-hour customer-service window; delivery/read statuses arrive by
  webhook signed with the app secret (`X-Hub-Signature-256`). Implemented as the production option;
  not yet exercised against a real Meta account.
- Consent is not inferred from a published number: the dashboard records opt-ins with evidence.
