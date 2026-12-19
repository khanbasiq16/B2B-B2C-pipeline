import { describe, expect, it } from "vitest";
import { classifyEmail, clearEmailDomainCache, isSyntaxValid, validateEmail, type DnsResolver } from "../../src/modules/leadDatabase/emailValidation";
import { describePhone } from "../../src/modules/discovery/extraction/phones";
import { countryCodeFor } from "../../src/modules/leadDatabase/countries";
import { identityKey, normalizeAddress, scoreBusinessMatch } from "../../src/modules/leadDatabase/identity";
import { computeConfidence, computeLeadScore, DEFAULT_WEIGHTS, qualityFor, weightsFromEnv, type ScoringInput } from "../../src/modules/leadDatabase/scoring";
import { prepareBusiness, mergeFields } from "../../src/modules/leadDatabase/ingest";
import { choosePrimaryEmail } from "../../src/modules/leadDatabase/enrich";

const resolver = (map: Record<string, { mx?: string[]; a?: boolean; error?: string }>): DnsResolver => ({
  async resolveMx(d) {
    const e = map[d];
    if (!e) throw Object.assign(new Error("nx"), { code: "ENOTFOUND" });
    if (e.error) throw Object.assign(new Error(e.error), { code: e.error });
    if (!e.mx?.length) throw Object.assign(new Error("nodata"), { code: "ENODATA" });
    return e.mx.map((exchange, priority) => ({ exchange, priority }));
  },
  async resolveAny(d) {
    const e = map[d];
    if (e?.error) throw Object.assign(new Error(e.error), { code: e.error });
    return Boolean(e?.a || e?.mx?.length);
  },
});

describe("email classification", () => {
  it("separates role inboxes from named people without inferring addresses", () => {
    expect(classifyEmail("info@acme.com")).toEqual({ type: "INFO", roleBased: true });
    expect(classifyEmail("sales@acme.com").type).toBe("SALES");
    expect(classifyEmail("support@acme.com").type).toBe("SUPPORT");
    expect(classifyEmail("marketing@acme.com").type).toBe("MARKETING");
    expect(classifyEmail("contact@acme.com").type).toBe("CONTACT");
    expect(classifyEmail("hello@acme.com").type).toBe("GENERAL");
    expect(classifyEmail("jane.doe@acme.com")).toEqual({ type: "PERSONAL", roleBased: false });
    expect(classifyEmail("x7@acme.com").type).toBe("OTHER");
  });

  it("checks syntax strictly", () => {
    expect(isSyntaxValid("a.b@acme.co.uk")).toBe(true);
    for (const bad of ["a..b@acme.com", ".a@acme.com", "a@acme", "a@-acme.com", "a b@acme.com", "info@acme.comcall"]) {
      // the last one is syntactically valid but has a fake TLD; DNS catches it below
      if (bad === "info@acme.comcall") continue;
      expect(isSyntaxValid(bad), bad).toBe(false);
    }
  });
});

describe("email validation (no SMTP)", () => {
  it("assigns MX_VALID / DOMAIN_VALID / INVALID / DISPOSABLE / SYNTAX_VALID", async () => {
    clearEmailDomainCache();
    const r = resolver({ "acme.com": { mx: ["mx1.acme.com"] }, "nomx.com": { a: true }, "flaky.com": { error: "ETIMEOUT" } });
    expect((await validateEmail("Info@Acme.com", r)).status).toBe("MX_VALID");
    expect((await validateEmail("info@nomx.com", r)).status).toBe("DOMAIN_VALID");
    expect((await validateEmail("info@acme.comcall", r)).status).toBe("INVALID");
    expect((await validateEmail("x@mailinator.com", r)).status).toBe("DISPOSABLE");
    expect((await validateEmail("bad@@x.com", r)).status).toBe("INVALID");
    const flaky = await validateEmail("info@flaky.com", r);
    expect(flaky.status).toBe("SYNTAX_VALID");
    expect(flaky.checks.error).toMatch(/ETIMEOUT/);
    const v = await validateEmail("info@acme.com", r);
    expect(v).toMatchObject({ email: "info@acme.com", type: "INFO", roleBased: true, checks: { mx: ["mx1.acme.com"] } });
  });

  it("prefers a valid on-domain role inbox as the primary email", async () => {
    clearEmailDomainCache();
    const r = resolver({ "acme.com": { mx: ["m"] }, "gmail.com": { mx: ["g"] }, "dead.com": {} });
    const vals = [await validateEmail("owner@gmail.com", r), await validateEmail("jane@acme.com", r), await validateEmail("info@acme.com", r), await validateEmail("x@dead.com", r)];
    expect(choosePrimaryEmail(vals, "acme.com")?.email).toBe("info@acme.com");
  });
});

describe("phones and countries", () => {
  it("never invents a country code", () => {
    expect(describePhone("(214) 555-0123", null)).toMatchObject({ e164: null, valid: false });
    expect(describePhone("(214) 555-0123", "US")).toMatchObject({ e164: "+12145550123", country: "US", callingCode: "1", valid: true });
    expect(describePhone("+44 20 7946 0958", null)).toMatchObject({ e164: "+442079460958", country: "GB", callingCode: "44" });
    expect(describePhone("0300 1234567", "PK")).toMatchObject({ e164: "+923001234567", country: "PK" });
    expect(describePhone("12", "US")).toMatchObject({ valid: false, e164: null });
  });

  it("maps country names and aliases to ISO codes", () => {
    expect(countryCodeFor("USA")).toBe("US");
    expect(countryCodeFor("United Kingdom")).toBe("GB");
    expect(countryCodeFor("UK")).toBe("GB");
    expect(countryCodeFor("Pakistan")).toBe("PK");
    expect(countryCodeFor("UAE")).toBe("AE");
    expect(countryCodeFor("de")).toBe("DE");
    expect(countryCodeFor("Atlantis")).toBeNull();
  });
});

describe("Lead Database identity", () => {
  it("domain is the identity when known, otherwise name+city+phone/address", () => {
    expect(identityKey({ domain: "Acme.com", companyName: "Acme" })).toBe("d:acme.com");
    expect(identityKey({ companyName: "Acme Ltd", city: "London", countryCode: "GB", phone: "+442079460958" })).toBe("n:acme|london|gb|+442079460958");
    expect(normalizeAddress("10, Downing Street")).toBe("10 downing st");
  });

  it("HIGH / MEDIUM / LOW confidence", () => {
    expect(scoreBusinessMatch({ domain: "a.com" }, { domain: "a.com" }).confidence).toBe("HIGH");
    expect(scoreBusinessMatch({ companyName: "Acme", city: "Leeds", address: "1 High Street" }, { companyName: "Acme Ltd", city: "leeds", address: "1 High St" }).confidence).toBe("HIGH");
    expect(scoreBusinessMatch({ companyName: "Acme", city: "Leeds", phone: "+44113" }, { companyName: "Acme", city: "Leeds", phone: "+44113" }).confidence).toBe("MEDIUM");
    expect(scoreBusinessMatch({ domain: "a.com", phone: "+1" }, { domain: "b.com", phone: "+1" }).confidence).toBe("LOW");
    expect(scoreBusinessMatch({ email: "x@gmail.com", companyName: "A" }, { email: "x@gmail.com", companyName: "B" }).confidence).toBe("LOW");
    // Franchise branches: same name and city, different addresses → not merged.
    expect(scoreBusinessMatch({ companyName: "Pizza Co", city: "Leeds", address: "1 A St" }, { companyName: "Pizza Co", city: "Leeds", address: "9 B Rd" }).confidence).toBe("MEDIUM");
  });

  it("prepares records without inventing data and merges by filling blanks only", () => {
    const p = prepareBusiness({ externalId: "x", companyName: "Acme", website: "https://www.yelp.com/biz/acme", phone: "(214) 555-0123", email: "INFO@acme.com " }, null);
    expect(p.domain).toBeNull(); // directory link is not the business website
    expect(p.phone).toBeNull(); // no country known → not normalized
    expect(p.phoneRaw).toBe("(214) 555-0123");
    expect(p.email).toBe("info@acme.com");
    const existing = { companyName: "acme.com", domain: "acme.com", email: "sales@acme.com", phone: null, social: {}, website: "https://acme.com" } as any;
    const u = mergeFields(existing, { ...prepareBusiness({ externalId: "y", companyName: "Acme Roofing", email: "info@acme.com", phone: "+12145550123" }, "US"), nameIsGuess: false });
    expect(u.email).toBeUndefined();
    expect(u.phone).toBe("+12145550123");
    expect(u.companyName).toBe("Acme Roofing");
  });
});

describe("lead scoring", () => {
  const base: ScoringInput = {
    crawlStatus: "CRAWLED",
    website: "https://acme.com",
    email: "info@acme.com",
    emailStatus: "MX_VALID",
    phone: "+12145550123",
    contactPageUrl: "https://acme.com/contact",
    ownSiteContactEvidence: true,
    industryText: "Roofing contractor in Dallas",
    city: "Dallas",
    state: "TX",
    countryCode: "US",
    sourceReliability: 0.8,
    lastVerifiedAt: new Date(),
  };
  const ctx = { terms: ["roofing"], locations: [{ city: "Dallas", countryCode: "US" }] };

  it("scores 0–100 with categories and a breakdown", () => {
    const full = computeLeadScore(base, ctx);
    expect(full.score).toBeGreaterThanOrEqual(95);
    expect(full.quality).toBe("EXCELLENT");
    const bare = computeLeadScore({ ...base, crawlStatus: "PENDING", email: null, emailStatus: "UNKNOWN", phone: null, contactPageUrl: null, ownSiteContactEvidence: false, industryText: "", city: null, countryCode: null, sourceReliability: 0.5, lastVerifiedAt: null }, ctx);
    expect(bare.score).toBeLessThan(20);
    expect(bare.quality).toBe("LOW");
    expect([qualityFor(80), qualityFor(79), qualityFor(59), qualityFor(39)]).toEqual(["EXCELLENT", "GOOD", "AVERAGE", "LOW"]);
  });

  it("a website alone never makes a good lead", () => {
    const siteOnly = computeLeadScore({ ...base, email: null, emailStatus: "UNKNOWN", phone: null, ownSiteContactEvidence: false, contactPageUrl: null, industryText: "", lastVerifiedAt: null }, { terms: ["roofing"], locations: [] });
    expect(siteOnly.score).toBeLessThan(40);
  });

  it("weights are configurable and confidence is separate", () => {
    const w = weightsFromEnv('{"phone":50,"bogus":5,"mx":-1}');
    expect(w.phone).toBe(50);
    expect(w.mx).toBe(DEFAULT_WEIGHTS.mx);
    expect(weightsFromEnv("not json")).toEqual({ ...DEFAULT_WEIGHTS });
    expect(computeConfidence({ sourceCount: 3, crawled: true, ownSiteContactEvidence: true, hasDomain: true })).toBe(100);
    expect(computeConfidence({ sourceCount: 1, crawled: false, ownSiteContactEvidence: false, hasDomain: false })).toBe(30);
  });
});

describe("name normalization", () => {
  it("drops legal forms, punctuation and diacritics but keeps non-Latin names", async () => {
    const { normalizedName } = await import("../../src/modules/leadDatabase/identity");
    expect(normalizedName("Acme Ltd.")).toBe("acme");
    expect(normalizedName("ACME, LLC")).toBe("acme");
    expect(normalizedName("Smith & Sons Pvt Ltd")).toBe("smith and sons");
    expect(normalizedName("Café Müller GmbH")).toBe("cafe muller");
    expect(normalizedName("شركة النور")).toBe("شركة النور");
  });
});
