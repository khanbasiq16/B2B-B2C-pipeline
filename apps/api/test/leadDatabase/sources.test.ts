import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { env } from "../../src/lib/env";
import { buildOverpassQuery, overpassAdapter, overpassUrls, tagsForQuery } from "../../src/modules/leadDatabase/sources/overpass";
import { braveSearchAdapter } from "../../src/modules/leadDatabase/sources/braveSearch";
import { makeDirectoryAdapter, parseDirectoryPage, type DirectoryConfig } from "../../src/modules/leadDatabase/sources/directory";
import { urlListAdapter } from "../../src/modules/leadDatabase/sources/urlList";
import { instagramAdapter, instagramUsername } from "../../src/modules/leadDatabase/sources/instagram";
import { buildSearchQuery, queriesForJob } from "../../src/modules/leadDatabase/sources/queryBuilder";
import { sourceContext, sourceFetch } from "../../src/modules/leadDatabase/sources/context";
import { SourceError, type DiscoveryQuery, type SourceContext } from "../../src/modules/leadDatabase/sources/types";

const q = (over: Partial<DiscoveryQuery> = {}): DiscoveryQuery => ({
  industry: "Digital Marketing",
  category: null,
  keywords: [],
  location: { country: "United Kingdom", countryCode: "GB", city: "London" },
  requireWebsite: true,
  limit: 50,
  ...over,
});

/** A SourceContext whose fetch is scripted per URL. */
function fakeCtx(handler: (url: string, init?: any) => { status: number; body: string }): SourceContext & { calls: { url: string; init?: any }[] } {
  const calls: { url: string; init?: any }[] = [];
  return {
    calls,
    config: {},
    userAgent: "Test/1",
    fetch: async (url, init) => {
      calls.push({ url, init });
      const r = handler(url, init);
      return { status: r.status, headers: { get: () => null }, text: async () => r.body };
    },
  };
}

describe("query builder", () => {
  it("builds provider queries from industry, keywords and location", () => {
    expect(buildSearchQuery(q())).toBe("Digital Marketing in London, United Kingdom");
    expect(buildSearchQuery(q({ keywords: ["SEO agency", "PPC agency"] }))).toBe('("Digital Marketing" OR "SEO agency" OR "PPC agency") in London, United Kingdom');
    const qs = queriesForJob({ industry: "IT", category: null, keywords: [], locations: [{ city: "Toronto", countryCode: "CA" }, { city: "Karachi", countryCode: "PK" }], requireWebsite: true }, 10);
    expect(qs.map((x) => x.location.city)).toEqual(["Toronto", "Karachi"]);
  });
});

describe("OpenStreetMap / Overpass adapter", () => {
  it("maps industries to OSM tags and falls back to a name search", () => {
    expect(tagsForQuery(q({ industry: "Construction Companies" })).tags).toContainEqual(["office", "construction_company"]);
    expect(tagsForQuery(q({ industry: "Shopify Development Agencies" })).tags).toContainEqual(["office", "it"]);
    expect(tagsForQuery(q({ industry: "Pottery studios" }))).toEqual({ tags: [], nameTerms: ["Pottery studios"] });
  });

  it("builds bounded Overpass QL with area filters and website requirement", () => {
    const ql = buildOverpassQuery(q({ industry: "Real Estate Agencies", location: { countryCode: "AE", city: "Dubai" } }), 40);
    expect(ql).toContain('area["ISO3166-1"="AE"][admin_level=2]->.country;');
    expect(ql).toContain('area["name"="Dubai"]["boundary"="administrative"]->.city;');
    expect(ql).toContain('nwr["office"="estate_agent"]["name"]["website"](area.country)(area.city);');
    expect(ql).toContain('["contact:website"]');
    expect(ql).toMatch(/out center tags 40;$/);
    expect(() => buildOverpassQuery(q({ location: {} }), 10)).toThrow(SourceError);
    // A state is pinned by its ISO 3166-2 prefix instead of intersecting the (huge) country area.
    const state = buildOverpassQuery(q({ category: "Roofing Contractors", location: { countryCode: "US", state: "Alabama" } }), 60);
    expect(state).toContain('area["name"="Alabama"]["boundary"="administrative"]["ISO3166-2"~"^US-"]->.state;');
    expect(state).not.toContain("area.country");
    expect(state).toContain('nwr["craft"="roofer"]["name"]["website"](area.state);');
  });

  it("normalizes OSM elements using only tags that are present", () => {
    const nb = overpassAdapter.normalize(
      {
        type: "node",
        id: 42,
        tags: {
          name: "Acme Digital",
          website: "https://acme.example",
          "contact:email": "hello@acme.example",
          phone: "+44 20 7946 0958;+44 20 7946 0000",
          "addr:housenumber": "10",
          "addr:street": "Downing Street",
          "addr:city": "London",
          "addr:postcode": "SW1A 2AA",
          office: "advertising_agency",
          "contact:facebook": "https://facebook.com/acmedigital",
        },
      },
      q()
    )!;
    expect(nb).toMatchObject({
      externalId: "osm:node/42",
      sourceUrl: "https://www.openstreetmap.org/node/42",
      companyName: "Acme Digital",
      website: "https://acme.example",
      email: "hello@acme.example",
      phone: "+44 20 7946 0958",
      address: "10 Downing Street",
      city: "London",
      postalCode: "SW1A 2AA",
      countryCode: "GB",
      category: "office=advertising_agency",
      social: { facebook: "https://facebook.com/acmedigital" },
    });
    expect(overpassAdapter.normalize({ type: "way", id: 1, tags: { office: "it" } }, q())).toBeNull();
    expect(overpassAdapter.getSourceMetadata().attribution).toMatch(/OpenStreetMap contributors/);
  });

  it("returns elements and treats busy responses as retryable", async () => {
    const ok = fakeCtx(() => ({ status: 200, body: JSON.stringify({ elements: [{ type: "node", id: 7, tags: { name: "X" } }] }) }));
    const page = await overpassAdapter.search(q({ industry: `Lawyers ${Date.now()}` }), null, ok);
    expect(page.records).toHaveLength(1);
    expect(page.nextCursor).toBeNull();
    expect(ok.calls[0].init.method).toBe("POST");
    expect(ok.calls[0].init.body).toMatch(/^data=/);

    const busy = fakeCtx(() => ({ status: 504, body: "busy" }));
    await expect(overpassAdapter.search(q({ industry: `Accountants ${Date.now()}` }), null, busy)).rejects.toMatchObject({ retryable: true });
  });

  it("falls back to the next configured Overpass server when one is busy", async () => {
    expect(overpassUrls(" https://a.example/api/interpreter , https://b.example/api/interpreter,")).toEqual([
      "https://a.example/api/interpreter",
      "https://b.example/api/interpreter",
    ]);
    const original = env.OVERPASS_API_URL;
    (env as { OVERPASS_API_URL: string }).OVERPASS_API_URL = "https://a.example/api/interpreter,https://b.example/api/interpreter,https://c.example/api/interpreter";
    try {
      const ctx = fakeCtx((url) =>
        url.startsWith("https://a.") ? { status: 502, body: "busy" }
        : url.startsWith("https://b.") ? { status: 200, body: JSON.stringify({ elements: [], remark: "runtime error: open64: 2 No such file osm3s_osm_base" }) }
        : { status: 200, body: JSON.stringify({ elements: [{ type: "node", id: 9, tags: { name: "Y" } }] }) }
      );
      const page = await overpassAdapter.search(q({ industry: `Fallbacktest${Date.now()}` }), null, ctx);
      expect(page.records).toHaveLength(1);
      expect(ctx.calls.map((c) => new URL(c.url).host)).toEqual(["a.example", "b.example", "c.example"]);

      const allBusy = fakeCtx(() => ({ status: 503, body: "busy" }));
      await expect(overpassAdapter.search(q({ industry: `Allbusytest${Date.now()}` }), null, allBusy)).rejects.toMatchObject({ retryable: true, message: expect.stringMatching(/3 server/) });
      expect(allBusy.calls).toHaveLength(3);

      // A client error (bad query) is not retried on other servers.
      const bad = fakeCtx(() => ({ status: 400, body: "parse error" }));
      await expect(overpassAdapter.search(q({ industry: `Badquerytest${Date.now()}` }), null, bad)).rejects.toMatchObject({ retryable: false });
      expect(bad.calls).toHaveLength(1);
    } finally {
      (env as { OVERPASS_API_URL: string }).OVERPASS_API_URL = original;
    }
  });
});

describe("Brave Search adapter", () => {
  const saved = { p: env.SEARCH_PROVIDER, k: env.SEARCH_PROVIDER_API_KEY };
  afterAll(() => Object.assign(env as any, { SEARCH_PROVIDER: saved.p, SEARCH_PROVIDER_API_KEY: saved.k }));

  it("is unavailable without SEARCH_PROVIDER=brave and a key", async () => {
    Object.assign(env as any, { SEARCH_PROVIDER: "", SEARCH_PROVIDER_API_KEY: "" });
    expect((await braveSearchAdapter.validateAvailability(sourceContext())).available).toBe(false);
    Object.assign(env as any, { SEARCH_PROVIDER: "brave", SEARCH_PROVIDER_API_KEY: "k-test" });
    expect((await braveSearchAdapter.validateAvailability(sourceContext())).available).toBe(true);
  });

  it("queries with the key header, paginates and skips directories", async () => {
    Object.assign(env as any, { SEARCH_PROVIDER: "brave", SEARCH_PROVIDER_API_KEY: "k-test" });
    const results = Array.from({ length: 20 }, (_, i) => ({ title: `Agency ${i} | London`, url: `https://agency${i}.co.uk/services?utm_source=x`, description: "<b>SEO</b> agency" }));
    results[3].url = "https://www.yelp.com/biz/x";
    const ctx = fakeCtx(() => ({ status: 200, body: JSON.stringify({ web: { results }, query: { more_results_available: true } }) }));
    const page = await braveSearchAdapter.search(q(), null, ctx);
    expect(ctx.calls[0].url).toContain("api.search.brave.com/res/v1/web/search");
    expect(ctx.calls[0].url).toContain("country=GB");
    expect(ctx.calls[0].init.headers["X-Subscription-Token"]).toBe("k-test");
    expect(page.nextCursor).toEqual({ v: 0, o: 1 });
    // The first page searches the first generated phrasing (with the city).
    expect(decodeURIComponent(new URL(ctx.calls[0].url).searchParams.get("q")!)).toBe("Digital Marketing in London, UK");
    const second = await braveSearchAdapter.search(q(), { v: 0, o: 1 }, ctx);
    expect(second.nextCursor).toEqual({ v: 1, o: 0 }); // two pages per phrasing, then the next phrasing
    const normalized = page.records.map((r) => braveSearchAdapter.normalize(r, q())).filter(Boolean);
    expect(normalized).toHaveLength(19);
    expect(normalized[0]).toMatchObject({ externalId: "brave:agency0.co.uk", companyName: "Agency 0", website: "https://agency0.co.uk", nameIsGuess: true, description: "SEO agency" });
  });

  it("a rejected key is not retryable; 429 is", async () => {
    Object.assign(env as any, { SEARCH_PROVIDER: "brave", SEARCH_PROVIDER_API_KEY: "bad" });
    await expect(braveSearchAdapter.search(q(), null, fakeCtx(() => ({ status: 401, body: "" })))).rejects.toMatchObject({ retryable: false });
    await expect(braveSearchAdapter.search(q(), null, fakeCtx(() => ({ status: 429, body: "" })))).rejects.toMatchObject({ retryable: true });
  });
});

describe("directory adapter framework (local fixture directory)", () => {
  let server: http.Server;
  let base: string;
  const cfg = (): DirectoryConfig => ({
    listUrl: `${base}/search?what={query}&where={city}&page={page}`,
    itemSelector: ".listing",
    fields: {
      name: { selector: "h2" },
      website: { selector: "a.site", attr: "href" },
      phone: { selector: ".tel" },
      address: { selector: ".addr" },
    },
    startPage: 1,
    maxPages: 2,
    redirectParam: "to",
    minIntervalMs: 1000,
    reliability: 0.6,
  });
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const u = new URL(req.url!, "http://x");
      if (u.pathname === "/robots.txt") return res.writeHead(200, { "content-type": "text/plain" }).end("User-agent: *\nDisallow: /private\n");
      const page = u.searchParams.get("page");
      const items =
        page === "1"
          ? `<div class="listing"><h2>Builders <b>Ltd</b></h2><a class="site" href="/out?to=https%3A%2F%2Fbuilders.example%2F%3Futm_source%3Ddir">Web</a><span class="tel">020 7946 0958</span><div class="addr">1 High St</div></div>
             <div class="listing"><h2>No Site Co</h2></div><div class="listing"><span>nameless</span></div>`
          : "";
      res.writeHead(200, { "content-type": "text/html" }).end(`<html><body>${items}</body></html>`);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it("parses listings with per-directory selectors and unwraps redirect links", () => {
    const records = parseDirectoryPage(
      `<div class="listing"><h2>A</h2><a class="site" href="/out?to=https%3A%2F%2Fa.example%2F">x</a></div>`,
      "https://dir.example/search",
      cfg()
    );
    expect(records[0]).toMatchObject({ name: "A", website: "https://a.example/" });
  });

  it("searches page by page over HTTP, honours robots.txt and stops on an empty page", async () => {
    const a = makeDirectoryAdapter("directory:fixture", "Fixture", cfg());
    expect((await a.validateAvailability(sourceContext())).available).toBe(true);
    const ctx = { ...sourceContext(), fetch: sourceFetch };
    const p1 = await a.search(q({ industry: "builders" }), null, ctx);
    expect(p1.records).toHaveLength(2);
    expect(p1.nextCursor).toBe(2);
    const nb = a.normalize(p1.records[0], q())!;
    expect(nb).toMatchObject({ companyName: "Builders Ltd", website: "https://builders.example/", phone: "020 7946 0958", address: "1 High St", city: "London" });
    const p2 = await a.search(q({ industry: "builders" }), 2, ctx);
    expect(p2).toEqual({ records: [], nextCursor: null });

    const blocked = makeDirectoryAdapter("directory:blocked", "Blocked", { ...cfg(), listUrl: `${base}/private/search?q={query}&p={page}` });
    await expect(blocked.search(q(), null, ctx)).rejects.toThrow(/robots\.txt/);
  });

  it("reports an invalid configuration as unavailable", async () => {
    const bad = makeDirectoryAdapter("directory:bad", "Bad", { listUrl: "not a url" });
    expect((await bad.validateAvailability(sourceContext())).available).toBe(false);
  });
});

describe("seed URL adapter", () => {
  it("dedupes seeds by domain and normalizes to homepages", async () => {
    const page = await urlListAdapter.search(q({ seedUrls: ["acme.com/contact", "https://www.acme.com", "beta.io", "not a url"] }), null, sourceContext());
    const out = page.records.map((r) => urlListAdapter.normalize(r, q())).filter(Boolean);
    expect(out.map((o) => o!.website)).toEqual(["https://acme.com", "https://beta.io"]);
  });
});

describe("Instagram Business Discovery (enrichment)", () => {
  const saved = { t: env.INSTAGRAM_ACCESS_TOKEN, i: env.INSTAGRAM_BUSINESS_ACCOUNT_ID };
  afterAll(() => Object.assign(env as any, { INSTAGRAM_ACCESS_TOKEN: saved.t, INSTAGRAM_BUSINESS_ACCOUNT_ID: saved.i }));

  it("extracts usernames only from profile URLs", () => {
    expect(instagramUsername("https://www.instagram.com/acme.studio/")).toBe("acme.studio");
    expect(instagramUsername("https://instagram.com/p/xyz")).toBeNull();
    expect(instagramUsername("https://example.com/acme")).toBeNull();
  });

  it("needs credentials and only enriches; never searches", async () => {
    Object.assign(env as any, { INSTAGRAM_ACCESS_TOKEN: "", INSTAGRAM_BUSINESS_ACCOUNT_ID: "" });
    expect((await instagramAdapter.validateAvailability(sourceContext())).available).toBe(false);
    expect(await instagramAdapter.search(q(), null, sourceContext())).toEqual({ records: [], nextCursor: null });
    expect(instagramAdapter.getSourceMetadata().role).toBe("enrichment");
  });

  it("calls the Graph API business_discovery field and fills only blanks", async () => {
    Object.assign(env as any, { INSTAGRAM_ACCESS_TOKEN: "tok", INSTAGRAM_BUSINESS_ACCOUNT_ID: "1789" });
    const ctx = fakeCtx(() => ({ status: 200, body: JSON.stringify({ business_discovery: { name: "Acme", biography: "We build brands", website: "https://acme.example" } }) }));
    const d = await instagramAdapter.fetchDetails!({ externalId: "x", companyName: "Acme", website: null, social: { instagram: "https://instagram.com/acme" } }, ctx);
    expect(ctx.calls[0].url).toContain("/1789?fields=");
    expect(decodeURIComponent(ctx.calls[0].url)).toContain("business_discovery.username(acme)");
    expect(d).toEqual({ description: "We build brands", website: "https://acme.example" });
    const notPro = fakeCtx(() => ({ status: 400, body: "{}" }));
    expect(await instagramAdapter.fetchDetails!({ externalId: "x", companyName: "A", social: { instagram: "https://instagram.com/acme" } }, notPro)).toBeNull();
  });
});

describe("Overpass term priority", () => {
  it("searches the specific business type, not the broad industry group", () => {
    expect(tagsForQuery(q({ industry: "Home Services", category: "HVAC Companies" })).tags).toEqual([["craft", "hvac"]]);
    expect(tagsForQuery(q({ industry: "Home Services", category: "Pool Builders" }))).toEqual({ tags: [], nameTerms: ["Pool Builders"] });
    expect(tagsForQuery(q({ industry: "Real Estate", category: null })).tags).toContainEqual(["office", "estate_agent"]);
  });
});
