import { describe, expect, it } from "vitest";
import fixtures from "../fixtures/roofingRegression.json";
import { classifyBusinessEvidence, type BusinessEvidence } from "../../src/modules/leadDatabase/classification/classifier";
import { assessEmails, contactQualityScore, DIRECTORY_PAGE_THRESHOLD } from "../../src/modules/leadDatabase/classification/contacts";
import { decideCountry, postalAddressesIn } from "../../src/modules/leadDatabase/classification/country";
import { DEFAULT_QUALIFICATION, qualifyLead, type QualificationSettings } from "../../src/modules/leadDatabase/classification/qualification";
import { knowledgeSearchQueries, webSearchQueries } from "../../src/modules/leadDatabase/classification/queries";
import { prequalifyCandidate } from "../../src/modules/leadDatabase/classification/service";
import { taxonomyFor, TAXONOMIES } from "../../src/modules/leadDatabase/classification/taxonomy";
import { crawlWebsite, type CrawlConfig, type CrawlIO } from "../../src/modules/discovery/crawler/websiteCrawler";
import type { NormalizedBusiness } from "../../src/modules/leadDatabase/sources/types";

/**
 * Regression tests from the real "Roofing Contractors" job (Dec 2026) that
 * qualified universities, cities, sports leagues, hotels and retailers.
 * Fixture data is the real Wikipedia/Wikidata metadata those results came with
 * and a slice of each site's crawled text.
 */

type Fx = {
  name: string;
  domain: string;
  crawlStatus: string;
  wiki: { title: string; description: string | null; extract: string; instanceOf: string[]; industries: string[] };
  site: { title: string | null; metaDescription: string | null; text: string } | null;
};
const FX = fixtures as Record<string, Fx>;

// The job exactly as it was created.
const JOB = {
  keywords: ["roofing contractor", "roofer", "roof repair", "roof replacement", "commercial roofing", "residential roofing"],
  category: "Roofing Contractors",
  industry: "Home Services",
  minRelevance: 40,
  options: {},
  locations: [{ country: "United States", countryCode: "US", state: "Arkansas" }],
};
const tax = taxonomyFor(JOB);

function evidence(d: string, withSite = true): BusinessEvidence {
  const f = FX[d];
  return {
    name: f.name,
    domain: f.domain,
    sourceDescription: f.wiki.description,
    sourceSnippet: f.wiki.extract,
    instanceOf: f.wiki.instanceOf,
    industries: f.wiki.industries,
    title: withSite ? f.site?.title ?? null : null,
    metaDescription: withSite ? f.site?.metaDescription ?? null : null,
    siteText: withSite ? f.site?.text ?? null : null,
  };
}

function searchRecord(d: string): NormalizedBusiness {
  const f = FX[d];
  return {
    externalId: `wikidata:${d}`,
    companyName: f.name,
    website: `https://${d}`,
    description: f.wiki.description,
    searchMeta: { source: "open_knowledge", query: "roofing company American", rank: 1, title: f.wiki.title, description: f.wiki.description, snippet: f.wiki.extract, instanceOf: f.wiki.instanceOf, industries: f.wiki.industries },
  };
}

const settings = (over: Partial<QualificationSettings> = {}): QualificationSettings => ({ ...DEFAULT_QUALIFICATION, reviewFloor: 40, typeRequired: true, ...over });

function decide(d: string, over: Partial<QualificationSettings> = {}, country = decideCountry({ wanted: "US", sourceCountries: ["US"], phoneCountries: ["US"] }), contacts = { businessEmails: 1, otherEmails: 0, phones: 1, contactQuality: 90 }) {
  const c = classifyBusinessEvidence(tax, evidence(d));
  return { c, q: qualifyLead({ classification: c, country, crawlStatus: FX[d].site ? "CRAWLED" : "FAILED", contacts, sourceReliability: 0.7, settings: settings(over), taxonomy: tax, hasSourceDescription: true }) };
}

const NEGATIVE: Record<string, RegExp> = {
  "ucfknights.com": /Sports/,
  "mlssoccer.com": /Sports/,
  "virginia.gov": /Government/,
  "indy.gov": /Government/,
  "seattle.gov": /Government/,
  "coachusa.com": /Transportation/,
  "target.com": /Retail/,
  "redroof.com": /Hotel/,
  "newellbrands.com": /Consumer goods/,
};

const POSITIVE: Record<string, "CONTRACTOR" | "SUPPLIER" | "MANUFACTURER"> = {
  "abcsupply.com": "SUPPLIER",
  "owenscorning.com": "MANUFACTURER",
  "gaf.com": "MANUFACTURER",
  "centimark.com": "CONTRACTOR",
  "certainteed.com": "MANUFACTURER",
  "jm.com": "MANUFACTURER",
  "becn.com": "SUPPLIER", // QXO (Beacon) — building products / roofing distribution
  "carlisle.com": "MANUFACTURER",
};

describe("roofing taxonomy is chosen from the job's words", () => {
  it("roofing keywords select the roofing taxonomy, not the broad 'Home Services' industry", () => {
    expect(tax.id).toBe("roofing");
    expect(taxonomyFor({ keywords: ["leather jacket manufacturers"] }).id).toBe("generic:leather jacket");
    expect(TAXONOMIES.map((t) => t.id)).toEqual(expect.arrayContaining(["roofing", "plumbing", "hvac"]));
  });

  it("generic words never become industry evidence for a generic industry", () => {
    const t = taxonomyFor({ keywords: ["commercial cleaning services", "repair"] });
    expect(t.core).toEqual(expect.arrayContaining(["cleaning"]));
    expect(t.core.join(" ")).not.toMatch(/\b(commercial|repair|services)\b/);
  });
});

describe("negative regression examples from the real job", () => {
  for (const [d, kind] of Object.entries(NEGATIVE)) {
    it(`${d} is not a roofing business and is rejected`, () => {
      const { c, q } = decide(d);
      expect(c.category).toBe("UNRELATED");
      expect(c.label).toMatch(kind);
      expect(c.industryRelevance).toBeLessThanOrEqual(20);
      expect(q.status).toBe("REJECTED");
      expect(q.decision).toMatch(/unrelated to roofing/);
    });

    it(`${d} is rejected before crawling from its search metadata`, () => {
      const p = prequalifyCandidate(JOB, searchRecord(d), d);
      expect(p.reject).toMatch(kind);
    });
  }

  it("Red Roof Inn: the word 'roof' in a hotel's name is not roofing evidence", () => {
    const c = classifyBusinessEvidence(tax, { name: "Red Roof Inn", domain: "redroof.com" });
    expect(c.industryRelevance).toBeLessThan(35);
    expect(c.positive.join(" ")).not.toMatch(/roof/);
  });

  it("an oil refiner whose summary mentions roofing materials is not a shingle manufacturer", () => {
    const c = classifyBusinessEvidence(tax, {
      name: "Lion Oil",
      domain: "lionoil.com",
      sourceDescription: "Oil company of the United States",
      snippet: "Lion Oil is an oil refinery in El Dorado, Arkansas producing fuels, asphalt and roofing materials.",
    });
    expect(c.category).not.toBe("MANUFACTURER");
  });

  it("a stadium's retractable roof is not roofing evidence", () => {
    const c = classifyBusinessEvidence(tax, { name: "Big Dome", sourceDescription: "Stadium with a retractable roof" });
    expect(c.category).toBe("UNRELATED");
    expect(c.positive).toHaveLength(0);
  });

  it("generic service words alone never qualify a business", () => {
    const c = classifyBusinessEvidence(tax, {
      name: "City Services Portal",
      domain: "example-services.com",
      siteText: "Licensed contractor services. Book an appointment for repair, installation and replacement. Free estimate. Commercial and residential service. ".repeat(20),
    });
    expect(c.industryRelevance).toBeLessThan(35);
    const q = qualifyLead({ classification: c, country: decideCountry({ wanted: "US", phoneCountries: ["US"], structuredCountries: ["US"] }), crawlStatus: "CRAWLED", contacts: { businessEmails: 1, otherEmails: 0, phones: 1, contactQuality: 90 }, sourceReliability: 0.7, settings: settings(), taxonomy: tax });
    // A US address and a phone number never qualify a business by themselves.
    expect(q.status).toBe("REJECTED");
  });
});

describe("positive regression examples keep their real business type", () => {
  for (const [d, type] of Object.entries(POSITIVE)) {
    it(`${d} is roofing, classified as ${type}`, () => {
      const { c, q } = decide(d);
      expect(c.industry).toBe("Roofing");
      expect(c.industryRelevance).toBeGreaterThanOrEqual(60);
      expect(c.category).toBe(type);
      // gaf.com could not be crawled in the real job: relevant, but no contact data — not rejected, not "qualified".
      expect(q.status).toBe(FX[d].site ? "QUALIFIED" : "CRAWL_FAILED");
      expect(q.decision).toMatch(new RegExp(`${FX[d].site ? "Qualified as" : "Relevant"} .*${type === "CONTRACTOR" ? "Contractor" : type === "SUPPLIER" ? "(Supplier|Distributor|Wholesaler)" : "(Manufacturer|Brand)"}`));
    });
  }

  it("manufacturers and suppliers are never labelled contractors, though their sites talk about contractors", () => {
    for (const d of ["owenscorning.com", "certainteed.com", "jm.com", "abcsupply.com", "carlisle.com", "gaf.com"]) {
      expect(decide(d).c.category).not.toBe("CONTRACTOR");
    }
  });

  it("encyclopedic industry 'roofing' confirms GAF even though its website could not be crawled", () => {
    const { c } = decide("gaf.com");
    expect(c.positive.join(" ")).toMatch(/encyclopedic industry: roofing/);
    expect(c.businessTypeConfidence).toBeGreaterThanOrEqual(80);
  });

  it("candidates whose roofing evidence is only on their website are crawled, not rejected", () => {
    // QXO's encyclopedia entry says "building products"; CertainTeed's says "building materials".
    for (const d of ["becn.com", "certainteed.com"]) expect(prequalifyCandidate(JOB, searchRecord(d), d).reject).toBeNull();
  });

  it("every positive example survives search pre-qualification", () => {
    for (const d of Object.keys(POSITIVE)) expect(prequalifyCandidate(JOB, searchRecord(d), d).reject).toBeNull();
  });
});

describe("user-selected business types", () => {
  it("Contractors only: CentiMark qualifies, ABC Supply and Owens Corning are rejected with the reason", () => {
    const only = { businessTypes: ["CONTRACTOR" as const] };
    expect(decide("centimark.com", only).q.status).toBe("QUALIFIED");
    const abc = decide("abcsupply.com", only).q;
    expect(abc.status).toBe("REJECTED");
    expect(abc.decision).toMatch(/Roofing (Material Supplier|Supplier|Distributor).*the job wants contractors/);
    expect(decide("owenscorning.com", only).q.decision).toMatch(/the job wants contractors/);
  });

  it("Contractors + Suppliers: ABC Supply qualifies as a supplier; manufacturers do not", () => {
    const both = { businessTypes: ["CONTRACTOR" as const, "SUPPLIER" as const] };
    expect(decide("abcsupply.com", both).q.status).toBe("QUALIFIED");
    expect(decide("jm.com", both).q.status).toBe("REJECTED");
  });

  it("search phrasings follow the selected types and the user's state", () => {
    const base = { keywords: JOB.keywords, category: JOB.category, industry: JOB.industry, countryCode: "US", countryName: "United States", place: "Texas" };
    const contractors = webSearchQueries({ ...base, businessTypes: ["CONTRACTOR"] });
    expect(contractors).toEqual(expect.arrayContaining(["residential roofing contractor Texas, USA", "commercial roofing contractor Texas, USA", "licensed roofing contractor Texas, USA", "roof replacement company Texas, USA"]));
    expect(contractors.join(" ")).not.toMatch(/supply|manufacturer/);
    const all = webSearchQueries({ ...base, businessTypes: ["CONTRACTOR", "SUPPLIER", "MANUFACTURER"] });
    expect(all.join(" ")).toMatch(/roofing supply company Texas, USA/);
    expect(all.join(" ")).toMatch(/roofing manufacturer Texas, USA/);
    // No state: a nationwide US search is spread over large states.
    const nationwide = webSearchQueries({ ...base, place: null, businessTypes: ["CONTRACTOR"] });
    expect(nationwide).toEqual(expect.arrayContaining(["roofing contractors in Texas", "roofing contractors in Florida"]));
  });

  it("Wikipedia phrasings are company-shaped and restricted to company articles", () => {
    const q = knowledgeSearchQueries({ keywords: JOB.keywords, category: JOB.category, industry: JOB.industry, countryCode: "US", countryName: "United States" });
    expect(q[0]).toBe('roofing contractor company American hastemplate:"Infobox company"');
    expect(q).not.toContain("roofer in USA");
    expect(q.some((x) => /roofing supply company/.test(x))).toBe(true);
  });
});

describe("country detection is evidence based", () => {
  it("a company address confirms the country", () => {
    expect(decideCountry({ wanted: "US", structuredCountries: ["United States"] })).toMatchObject({ status: "CONFIRMED" });
    expect(decideCountry({ wanted: "US", postalCountries: [{ country: "US", text: "Little Rock, AR 72201" }] }).summary).toMatch(/USA — confirmed from postal address/);
  });

  it("multi-location: a US address with a foreign HQ is still confirmed for the US", () => {
    // RoofTG: HQ in New Zealand, plant in California.
    const d = decideCountry({ wanted: "US", sourceCountries: ["NZ"], postalCountries: [{ country: "US", text: "Rancho Cucamonga, CA 91730" }], phoneCountries: ["NZ", "US"] });
    expect(d.status).toBe("CONFIRMED");
    expect(d.summary).toMatch(/also NZ/);
  });

  it("mentioning the USA is not evidence of being in the USA", () => {
    const d = decideCountry({ wanted: "US", text: "We ship across the USA. Proudly serving the United States." });
    expect(d.status).toBe("UNKNOWN");
    expect(d.summary).toMatch(/only mentions USA/);
  });

  it("a phone alone is likely; phone + country domain is confirmed; evidence only elsewhere is a mismatch", () => {
    expect(decideCountry({ wanted: "US", phoneCountries: ["US"] }).status).toBe("LIKELY");
    expect(decideCountry({ wanted: "GB", phoneCountries: ["GB"], domain: "acme.co.uk" }).status).toBe("CONFIRMED");
    expect(decideCountry({ wanted: "US", sourceCountries: ["CH"], phoneCountries: ["CH"] })).toMatchObject({ status: "MISMATCH" });
    expect(decideCountry({ wanted: "US", domain: "seattle.gov" }).status).toBe("LIKELY");
  });

  it("finds postal addresses in page text", () => {
    expect(postalAddressesIn("Visit us at 100 Main St, Little Rock, AR 72201 or call.")).toEqual([{ country: "US", text: "Little Rock, AR 72201" }]);
    expect(postalAddressesIn("Unit 4, Leeds LS1 4AP")).toEqual([{ country: "GB", text: "LS1 4AP" }]);
    expect(postalAddressesIn("roofing in the USA since 1990")).toEqual([]);
  });

  it("a country mismatch rejects an otherwise relevant roofing business", () => {
    const q = decide("centimark.com", {}, decideCountry({ wanted: "US", structuredCountries: ["GB"], phoneCountries: ["GB"] })).q;
    expect(q.status).toBe("REJECTED");
    expect(q.decision).toMatch(/UK, not USA/);
  });

  it("an unknown country sends a relevant business to review, not to qualified", () => {
    const q = decide("centimark.com", {}, decideCountry({ wanted: "US" })).q;
    expect(q.status).toBe("NEEDS_REVIEW");
    expect(q.decision).toMatch(/country not confirmed/);
  });
});

describe("contact extraction quality", () => {
  it("a staff directory page (ucfknights.com: 238 addresses) contributes only general business inboxes", () => {
    const page = "https://ucfknights.com/staff-directory";
    const emails = [
      ...Array.from({ length: 30 }, (_, i) => ({ email: `person${i}@athletics.ucf.edu`, method: "mailto", sourcePage: page })),
      ...Array.from({ length: 5 }, (_, i) => ({ email: `coach${i}@ucfknights.com`, method: "mailto", sourcePage: page })),
      { email: "info@ucfknights.com", method: "mailto", sourcePage: page },
    ];
    const a = assessEmails(emails, ["ucfknights.com"], "UCF Knights");
    expect(a.directoryPages).toEqual([page]);
    expect(a.kept.map((k) => k.email)).toEqual(["info@ucfknights.com"]);
    expect(a.dropped.length).toBe(35);
    expect(a.summary).toMatch(/1 business email/);
  });

  it("other organisations' addresses are dropped; a related domain of the same company is kept", () => {
    const a = assessEmails(
      [
        { email: "info@abcroofing.com", method: "mailto", sourcePage: "https://abcroofing-ar.com/contact" },
        { email: "editor@roofingmagazine.com", method: "text", sourcePage: "https://abcroofing-ar.com/news" },
        { email: "estimates@abcroofing-ar.com", method: "mailto", sourcePage: "https://abcroofing-ar.com/" },
      ],
      ["abcroofing-ar.com"],
      "ABC Roofing"
    );
    expect(a.kept.map((k) => [k.email, k.category])).toEqual([
      ["info@abcroofing.com", "GENERAL"],
      ["estimates@abcroofing-ar.com", "SALES"],
    ]);
    expect(a.dropped[0]).toMatchObject({ email: "editor@roofingmagazine.com", category: "EXTERNAL" });
  });

  it("classifies email kinds and keeps evidence (page title, method, addresses on the page)", () => {
    const a = assessEmails(
      [
        { email: "careers@acme-roofing.com", method: "mailto", sourcePage: "https://acme-roofing.com/jobs", pageTitle: "Careers" },
        { email: "john.smith@acme-roofing.com", method: "text", sourcePage: "https://acme-roofing.com/team", pageTitle: "Our team" },
        { email: "acmeroofing@gmail.com", method: "mailto", sourcePage: "https://acme-roofing.com/contact", pageTitle: "Contact" },
      ],
      ["acme-roofing.com"]
    );
    const by = Object.fromEntries(a.kept.map((k) => [k.email, k]));
    expect(by["careers@acme-roofing.com"].category).toBe("DEPARTMENT");
    expect(by["john.smith@acme-roofing.com"].category).toBe("PERSONAL");
    expect(by["acmeroofing@gmail.com"]).toMatchObject({ category: "FREEMAIL", evidence: { pageTitle: "Contact", method: "mailto", pageEmailCount: 1, domainRelation: "FREEMAIL" } });
    expect(contactQualityScore({ emails: a.kept, phones: 0, contactPage: true })).toBeLessThan(contactQualityScore({ emails: [{ category: "GENERAL" }], phones: 1, contactPage: true }));
  });

  it(`more than ${DIRECTORY_PAGE_THRESHOLD} addresses on one page marks a directory`, () => {
    const emails = Array.from({ length: DIRECTORY_PAGE_THRESHOLD + 1 }, (_, i) => ({ email: `m${i}@club.org`, method: "mailto", sourcePage: "https://club.org/members" }));
    expect(assessEmails(emails, ["club.org"]).kept).toHaveLength(0);
  });
});

/** In-memory site for the crawler. */
function io(pages: Record<string, { status: number; body: string } | null>): CrawlIO {
  return {
    fetch: async (url) => {
      const u = new URL(url);
      const p = pages[u.pathname];
      if (p === undefined) return { url, status: 404, body: "nf", contentType: "text/html" } as never;
      if (p === null) return { url, status: null, body: null, error: "ECONNRESET", contentType: null } as never;
      return { url, status: p.status, body: p.body, contentType: u.pathname === "/robots.txt" ? "text/plain" : "text/html" } as never;
    },
    render: async () => null,
    sleep: async () => {},
  };
}
const cfg: CrawlConfig = { userAgent: "Test/1", maxDepth: 1, maxPages: 5, timeoutMs: 1000, maxHtmlBytes: 1_000_000, delayMs: 0, browserFallback: false, defaultCountry: null, probeCommonPaths: true };

describe("crawling: failures, robots and duplicates", () => {
  it("a 403 homepage fails the crawl; a relevant business stays CRAWL_FAILED, not rejected", async () => {
    const r = await crawlWebsite("https://gaf.example/", cfg, io({ "/robots.txt": { status: 200, body: "User-agent: *\nAllow: /" }, "/": { status: 403, body: "Forbidden" } }));
    expect(r.status).toBe("FAILED");
    expect(r.error).toMatch(/403/);
    const c = classifyBusinessEvidence(tax, evidence("gaf.com", false));
    const q = qualifyLead({ classification: c, country: decideCountry({ wanted: "US", sourceCountries: ["US"] }), crawlStatus: "FAILED", contacts: { businessEmails: 0, otherEmails: 0, phones: 0, contactQuality: 0 }, sourceReliability: 0.7, settings: settings(), taxonomy: tax, hasSourceDescription: true });
    expect(q.status).toBe("CRAWL_FAILED");
    expect(q.decision).toMatch(/could not be crawled — no contact data yet/);
  });

  it("robots.txt unreachable is treated as disallow (no pages fetched)", async () => {
    const r = await crawlWebsite("https://x.example/", cfg, io({ "/robots.txt": null }));
    expect(r.status).toBe("BLOCKED_BY_ROBOTS");
    expect(r.pages).toHaveLength(0);
  });

  it("the same email on several pages is stored once; addresses, page titles and schema types are captured", async () => {
    const home = `<html><head><title>Arkansas Roof Pros | Roof Repair in Little Rock</title>
      <script type="application/ld+json">{"@type":"RoofingContractor","name":"Arkansas Roof Pros","address":{"addressLocality":"Little Rock","addressRegion":"AR","addressCountry":"US"}}</script></head>
      <body><a href="/contact">Contact</a> <a href="mailto:info@arkroofpros.example">info@arkroofpros.example</a><p>Residential roofing and roof replacement.</p></body></html>`;
    const contact = `<html><head><title>Contact us</title></head><body>Email info@arkroofpros.example · 500 Main St, Little Rock, AR 72201 <a href="tel:+15015550100">(501) 555-0100</a></body></html>`;
    const r = await crawlWebsite("https://arkroofpros.example/", cfg, io({ "/robots.txt": { status: 200, body: "User-agent: *\nAllow: /" }, "/": { status: 200, body: home }, "/contact": { status: 200, body: contact } }));
    expect(r.status).toBe("COMPLETED");
    expect(r.emails).toHaveLength(1);
    expect(r.emails[0]).toMatchObject({ email: "info@arkroofpros.example", pageTitle: "Arkansas Roof Pros | Roof Repair in Little Rock" });
    expect(r.postalAddresses).toEqual([{ country: "US", text: "Little Rock, AR 72201", sourcePage: "https://arkroofpros.example/contact" }]);
    expect(r.schemaTypes).toContain("RoofingContractor");
    expect(r.structuredCountries).toEqual(["US"]);
  });

  it("a relevant contractor with no published email or phone is CONTACT_MISSING, never shown as reachable", () => {
    const c = classifyBusinessEvidence(tax, { name: "Arkansas Roof Pros", title: "Roof Repair in Little Rock", schemaTypes: ["RoofingContractor"], siteText: "Residential roofing, roof repair and roof replacement. Free roof inspection. Licensed and insured roofers serving Little Rock.".repeat(3) });
    expect(c.category).toBe("CONTRACTOR");
    const q = qualifyLead({ classification: c, country: decideCountry({ wanted: "US", structuredCountries: ["US"] }), crawlStatus: "CRAWLED", contacts: { businessEmails: 0, otherEmails: 0, phones: 0, contactQuality: 0 }, sourceReliability: 0.6, settings: settings(), taxonomy: tax });
    expect(q.status).toBe("CONTACT_MISSING");
    const phoneOnly = qualifyLead({ classification: c, country: decideCountry({ wanted: "US", structuredCountries: ["US"] }), crawlStatus: "CRAWLED", contacts: { businessEmails: 0, otherEmails: 0, phones: 1, contactQuality: 30 }, sourceReliability: 0.6, settings: settings(), taxonomy: tax });
    expect(phoneOnly.status).toBe("PARTIALLY_ENRICHED");
  });

  it("keeps five separate scores on every decision", () => {
    const { q } = decide("abcsupply.com");
    expect(Object.keys(q.scores).sort()).toEqual(["businessTypeConfidence", "contactQuality", "geographicConfidence", "industryRelevance", "sourceReliability"]);
    expect(q.reasons.join("\n")).toMatch(/Industry: Roofing — relevance \d+\/100/);
    expect(q.reasons.join("\n")).toMatch(/Business type: Roofing .* — confidence \d+\/100/);
  });
});
