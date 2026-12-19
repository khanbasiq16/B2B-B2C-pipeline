import { describe, expect, it } from "vitest";
import * as cheerio from "cheerio";
import { expandQueries, stem } from "../../src/modules/leadDatabase/keyword/queryExpansion";
import { precheckCandidate, relevanceProfile, scoreRelevance } from "../../src/modules/leadDatabase/keyword/relevance";
import { knowledgeQueries, looksLikeOrganization, openKnowledgeAdapter, timing } from "../../src/modules/leadDatabase/sources/openKnowledge";
import { localTsQuery } from "../../src/modules/leadDatabase/sources/localIndex";
import { collectExternalLinks, crawlWebsite, detectPlatform } from "../../src/modules/discovery/crawler/websiteCrawler";
import { countPhrase } from "../../src/modules/leadDatabase/keyword/relevance";
import type { DiscoveryQuery, SourceContext } from "../../src/modules/leadDatabase/sources/types";

const leatherJob = { keywords: ["Leather Jacket Manufacturers"], category: null, industry: null, locations: [{ country: "United States", countryCode: "US" }] };
const q = (over: Partial<DiscoveryQuery> = {}): DiscoveryQuery => ({
  industry: null,
  category: null,
  keywords: ["Leather Jacket Manufacturers"],
  location: { country: "United States", countryCode: "US" },
  requireWebsite: true,
  limit: 50,
  ...over,
});

describe("query expansion", () => {
  it("generates buyer-style B2B phrasings from one keyword and a country", () => {
    const e = expandQueries({ keywords: ["Leather Jacket Manufacturers"], countryCode: "US", countryName: "United States" });
    expect(e.products).toEqual(["leather jacket"]);
    expect(e.businessTypes).toEqual(["manufacturer"]);
    expect(e.terms).toEqual(["leather", "jacket"]);
    expect(e.queries).toEqual(
      expect.arrayContaining([
        "Leather Jacket Manufacturers in USA",
        "wholesale leather jacket suppliers USA",
        "leather apparel suppliers USA",
        "leather garment factories USA",
        "private label leather jacket manufacturers",
        "custom leather jacket manufacturers USA",
        "B2B leather jacket suppliers USA",
      ])
    );
    expect(new Set(e.queries.map((x) => x.toLowerCase())).size).toBe(e.queries.length);
  });

  it("uses service phrasings for non-B2B business types", () => {
    const e = expandQueries({ keywords: [], category: "Roofing Contractors", countryCode: "US" });
    expect(e.products).toEqual(["roofing"]);
    expect(e.queries[0]).toBe("Roofing Contractors in USA");
    expect(e.queries).toContain("roofing companies in USA");
    expect(e.queries.join(" ")).not.toMatch(/wholesale|private label/);
  });

  it("stems plurals for matching", () => {
    expect(["jackets", "factories", "boxes", "glass"].map(stem)).toEqual(["jacket", "factory", "box", "glass"]);
  });
});

describe("relevance engine", () => {
  const p = relevanceProfile(leatherJob);

  it("scores a US leather jacket manufacturer high and explains why", () => {
    const r = scoreRelevance(p, {
      name: "Acme Leather Co",
      domain: "acmeleather.com",
      description: "Handmade leather jackets made in USA",
      text: "We manufacture leather jackets in our Brooklyn, NY 11201 factory. Wholesale and private label orders, MOQ 50. Contact us for a quote. Made in USA.",
      phoneCountry: "US",
      hasEmail: true,
      hasPhone: true,
      hasContactPage: true,
    });
    expect(r.score).toBeGreaterThanOrEqual(80);
    expect(r.breakdown.country).toBe(20);
    expect(r.reasons.join(" ")).toMatch(/business type signals/);
  });

  it("filters a sports brand with no leather/jacket content", () => {
    const r = scoreRelevance(p, { name: "Spalding", domain: "spalding.com", description: "Sporting goods company", text: "Basketballs, footballs and sports equipment. Shop now. Free shipping in the United States.", phoneCountry: "US", hasEmail: true });
    expect(r.score).toBeLessThanOrEqual(25);
    expect(r.reasons[0]).toMatch(/none of the keywords/);
  });

  it("caps a business whose evidence points to another country", () => {
    const r = scoreRelevance(p, { name: "Lewis Leathers", domain: "lewisleathers.co.uk", description: "British leather jacket maker", text: "Leather jackets handmade in London since 1892.", countryCode: "GB", phoneCountry: "GB", hasEmail: true });
    expect(r.breakdown.country).toBe(0);
    expect(r.score).toBeLessThanOrEqual(30);
  });

  it("rejects directories, news sites and wrong-country candidates before crawling", () => {
    expect(precheckCandidate(p, { domain: "yelp.com" })).toMatch(/directory/);
    expect(precheckCandidate(p, { domain: "fashionnews.com" })).toMatch(/news/);
    expect(precheckCandidate(p, { domain: "acme.it", countryCode: "IT" })).toMatch(/based in IT/);
    expect(precheckCandidate(p, { domain: "acme.com", countryCode: null })).toBeNull();
  });

  it("requires the product phrase, not the words scattered over a page", () => {
    const r = scoreRelevance(p, { name: "Big Sports", domain: "bigsports.com", text: "Leather basketballs. Rain jacket sale. Manufacturing since 1900. Made in USA.", phoneCountry: "US", hasEmail: true, hasPhone: true });
    expect(r.score).toBeLessThanOrEqual(35);
    expect(r.reasons[0]).toMatch(/never "leather jacket"/);
    // A trade form of the phrase counts.
    expect(scoreRelevance(p, { name: "Acme", domain: "acme.com", text: "Leather apparel and leather garments manufactured in our Texas factory. Made in USA.", phoneCountry: "US" }).score).toBeGreaterThan(50);
  });

  it("does not trust a site that only mentions another country", () => {
    const r = scoreRelevance(p, { name: "Lewis Leathers", domain: "lewisleathers.com", text: "Leather jackets handmade in London since 1892. Visit our London shop." });
    expect(r.breakdown.country).toBe(0);
    expect(r.reasons.join(" ")).toMatch(/mentions GB, never US/);
  });

  it("keeps associations and non-profits out", () => {
    const r = scoreRelevance(p, { name: "Leather Council", domain: "leathercouncil.org", text: "A non-profit membership organisation for the leather jacket industry in the USA. Our members manufacture leather jackets." });
    expect(r.score).toBeLessThanOrEqual(35);
    expect(r.reasons.join(" ")).toMatch(/association or non-profit/);
  });

  it("marks a blog page as non-business content", () => {
    const blog = Array.from({ length: 12 }, (_, i) => `Posted on May ${i + 1} by Jane Doe. Read more. Leave a comment. Leather jacket guide and tips.`).join(" ");
    const r = scoreRelevance(p, { name: "Jacket Blog", domain: "jacketstyle.com", text: blog });
    expect(r.breakdown.contentType).toBe(2);
  });
});

describe("open knowledge search (Wikipedia + Wikidata)", () => {
  it("builds Wikipedia phrasings including demonym forms", () => {
    const v = knowledgeQueries(q());
    expect(v[0]).toBe("Leather Jacket Manufacturers in USA");
    expect(v).toEqual(expect.arrayContaining(["leather jacket brand American", "leather jacket company American", "leather apparel company American"]));
  });

  it("resolves websites and ISO countries, and walks phrasings with a cursor", async () => {
    const calls: string[] = [];
    const ctx: SourceContext = {
      config: {},
      userAgent: "Test/1",
      fetch: async (url) => {
        calls.push(url);
        const u = new URL(url);
        let body: unknown;
        if (u.hostname === "en.wikipedia.org") {
          body = { query: { pages: [
            { title: "Schott NYC", description: "American clothing manufacturing company", pageprops: { wikibase_item: "Q1" } },
            { title: "A-2 jacket", description: "Flight jacket", pageprops: { wikibase_item: "Q2" } },
            { title: "Lewis Leathers", description: "British brand", pageprops: { wikibase_item: "Q3" } },
          ] } };
        } else if (u.searchParams.get("ids") === "Q1|Q2|Q3") {
          body = { entities: {
            Q1: { claims: { P856: [{ mainsnak: { datavalue: { value: "http://www.schottnyc.com/shop" } } }], P17: [{ mainsnak: { datavalue: { value: { id: "Q30" } } } }] } },
            Q2: { claims: {} },
            Q3: { claims: { P856: [{ mainsnak: { datavalue: { value: "http://www.lewisleathers.com" } } }], P159: [{ mainsnak: { datavalue: { value: { id: "Q84" } } } }], P17: [{ mainsnak: { datavalue: { value: { id: "Q145" } } } }] } },
          } };
        } else {
          body = { entities: { Q30: { claims: { P297: [{ mainsnak: { datavalue: { value: "US" } } }] } }, Q145: { claims: { P297: [{ mainsnak: { datavalue: { value: "GB" } } }] } }, Q84: { claims: {} } } };
        }
        return { status: 200, headers: { get: () => null }, text: async () => JSON.stringify(body) };
      },
    };
    const unique = q({ keywords: [`Leather Jacket Manufacturers ${Date.now()}`] });
    const page = await openKnowledgeAdapter.search(unique, null, ctx);
    expect(page.records.map((r) => r.title)).toEqual(["Schott NYC", "Lewis Leathers"]); // no website → dropped
    expect(page.nextCursor).toEqual({ v: 1 });
    expect(calls[0]).toContain("generator=search");
    const [schott, lewis] = page.records.map((r) => openKnowledgeAdapter.normalize(r, unique)!);
    expect(schott).toMatchObject({ externalId: "wikidata:Q1", companyName: "Schott NYC", website: "http://www.schottnyc.com", countryCode: "US" });
    expect(lewis.countryCode).toBe("GB");
  });

  it("keeps organizations and drops people, works and product models", () => {
    const c = (p: string, id: string) => ({ [p]: [{ mainsnak: { datavalue: { value: { id } } } }] });
    expect(looksLikeOrganization(c("P31", "Q4830453"))).toBe(true); // business
    expect(looksLikeOrganization({})).toBe(true);
    expect(looksLikeOrganization(c("P31", "Q5"))).toBe(false); // human
    expect(looksLikeOrganization(c("P31", "Q11424"))).toBe(false); // film
    expect(looksLikeOrganization({ P569: [{ mainsnak: { datavalue: { value: { time: "+1979" } } } }] })).toBe(false); // born
    expect(looksLikeOrganization(c("P176", "Q1"))).toBe(false); // has a manufacturer: a product
  });

  it("waits out throttling/maxlag a few times, then hands back as retryable", async () => {
    const waits: number[] = [];
    const saved = timing.sleep;
    timing.sleep = async (ms) => void waits.push(ms);
    try {
      let n = 0;
      const ctx: SourceContext = {
        config: {},
        userAgent: "T",
        fetch: async () => (++n === 1 ? { status: 429, headers: { get: (h: string) => (h === "retry-after" ? "2" : null) }, text: async () => "" } : { status: 200, headers: { get: () => null }, text: async () => JSON.stringify({ error: { code: "maxlag", info: "lag" } }) }),
      };
      await expect(openKnowledgeAdapter.search(q({ keywords: [`zzq ${Date.now()}`] }), null, ctx)).rejects.toMatchObject({ retryable: true, message: expect.stringMatching(/maxlag/) });
      expect(waits).toEqual([2000, 5000, 5000]);
      expect(n).toBe(4);
    } finally {
      timing.sleep = saved;
    }
  });
});

describe("local index + crawler link collection", () => {
  it("builds a prefix tsquery with trade synonyms", () => {
    expect(localTsQuery(q())).toBe("(leather:* & (jacket:* | apparel:* | garment:* | outerwear:*))");
  });

  it("collects off-site links once per origin, skipping same-site links", () => {
    const $ = cheerio.load(`<a href="/about">About</a><a href="https://supplier.example/x">Leather supplier</a><a href="https://supplier.example/y">again</a><a href="mailto:a@b.c">m</a><a href="https://www.acme.com/p">self</a>`);
    const out: { url: string; text: string; sourcePage: string }[] = [];
    collectExternalLinks($, "https://acme.com/", "acme.com", out);
    expect(out).toEqual([{ url: "https://supplier.example", text: "Leather supplier", sourcePage: "https://acme.com/" }]);
  });

  it("matches product phrases with a short gap and plural head", () => {
    const h = "our leather motorcycle jackets, a leather biker jacket and leather jackets. weather jacket. leatherjacket";
    expect(countPhrase(h, "leather jacket")).toBe(3);
  });

  it("detects Shopify from robots.txt and gates every page request through the shared platform slot", async () => {
    expect(detectPlatform("# Shopify storefront. Public product...")).toBe("shopify");
    expect(detectPlatform("User-agent: *\nDisallow: /admin")).toBeNull();
    const gates: string[] = [];
    const sleeps: number[] = [];
    const pages: Record<string, string> = {
      "https://shop.example/robots.txt": "# Shopify storefront\nUser-agent: *\nAllow: /",
      "https://shop.example/": `<html><body><a href="/pages/contact">Contact</a><p>${"Leather jackets. ".repeat(40)}</p></body></html>`,
      "https://shop.example/pages/contact": `<html><body><a href="mailto:hi@shop.example">mail</a></body></html>`,
    };
    const r = await crawlWebsite(
      "https://shop.example/",
      { userAgent: "T", maxDepth: 1, maxPages: 3, timeoutMs: 1000, maxHtmlBytes: 100000, delayMs: 100, browserFallback: false, defaultCountry: null, probeCommonPaths: false, platformGate: async (p) => void gates.push(p) },
      {
        fetch: async (url) => ({ url, status: pages[url] ? 200 : 404, contentType: url.endsWith(".txt") ? "text/plain" : "text/html", body: pages[url] ?? "nf", truncated: false }),
        render: async () => null,
        sleep: async (ms) => void sleeps.push(ms),
      }
    );
    expect(r.status).toBe("COMPLETED");
    expect(gates).toEqual(["shopify", "shopify"]); // homepage + contact page
    expect(sleeps.every((ms) => ms >= 3000)).toBe(true);
    expect(r.textSample).toMatch(/Leather jackets/);
  });
});

describe("email deobfuscation (found on real sites)", () => {
  it("does not turn sentences into addresses", async () => {
    const { extractEmails } = await import("../../src/modules/discovery/extraction/emails");
    const emails = (t: string) => extractEmails(cheerio.load(`<p>${t}</p>`)).map((e) => e.email);
    expect(emails("Play hoop at home. Shop now")).toEqual([]); // spalding.com
    expect(emails("Trade in any item at The Frye Company.com")).toEqual([]); // thefryecompany.com
    expect(emails("info [at] acme [dot] com")).toEqual(["info@acme.com"]);
    expect(emails("info(at)acme.com")).toEqual(["info@acme.com"]);
    expect(emails("sales at acme dot co dot uk")).toEqual(["sales@acme.co.uk"]);
  });
});
