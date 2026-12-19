import { describe, expect, it } from "vitest";
import { parseGoogleSerp, resolveGoogleHref, stripTracking } from "../../src/modules/discovery/search/serpParser";
import { candidatesFromSerp, nameFromTitle } from "../../src/modules/discovery/search/candidates";
import { isDirectoryDomain } from "../../src/modules/discovery/search/directories";

// Hand-built pages using Google's long-standing structural hooks (#tads,
// #bottomads, [data-text-ad], #rso, a > h3, [data-cid]). They are NOT
// recordings of live results pages — see test/fixtures/serp/README.md for
// validating against real captures.
const PAGE_URL = "https://www.google.com/search?q=roofing+contractor+dallas+tx&hl=en";
const SERP = `<html><body>
<form><textarea name="q">roofing contractor dallas tx</textarea></form>
<div id="tads">
  <div><span>Sponsored</span></div>
  <div data-text-ad="1">
    <div><span>Acme Roofing</span></div>
    <a href="https://www.googleadservices.com/pagead/aclk?sa=L&adurl=https://www.acmeroofing.com/landing"
       data-pcu="https://www.acmeroofing.com/landing?gclid=abc&utm_source=google,https://www.acmeroofing.com/">
      <div role="heading">Dallas Roof Repair - Free Estimates Today</div>
      <span>https://www.acmeroofing.com</span>
    </a>
    <div><span>Licensed and insured roofers serving Dallas since 1998. Call today for a free roof inspection.</span></div>
  </div>
  <div data-text-ad="1">
    <div><span>Bright Roofs</span></div>
    <a href="https://www.googleadservices.com/pagead/aclk?adurl=https%3A%2F%2Fbrightroofs.com%2Fdallas">
      <div role="heading">Storm Damage? Bright Roofs Can Help</div>
      <span>brightroofs.com › dallas</span>
    </a>
  </div>
</div>
<div id="rso">
  <div class="g"><a href="https://www.yelp.com/search?find_desc=roofing"><h3>Top 10 Best Roofers in Dallas - Yelp</h3></a><cite>https://www.yelp.com</cite><div>Reviews of roofers.</div></div>
  <div class="g"><a href="/url?q=https://www.bestroofs.com/%3Fsrsltid%3Dxyz&amp;sa=U"><h3>Best Roofs Dallas | Roofing Contractor</h3></a><cite>www.bestroofs.com</cite><div>Family owned roofing company in Dallas.</div></div>
  <div class="g"><a href="https://www.acmeroofing.com/about"><h3>About Acme Roofing</h3></a><div>Since 1998.</div></div>
  <div class="g"><a href="https://www.bestroofs.com/?srsltid=other"><h3>Best Roofs again</h3></a></div>
  <div class="g"><a href="https://www.googleadservices.com/pagead/aclk?adurl=https://organic-with-tracking.com/"><h3>Organic With Ad URL</h3></a></div>
</div>
<div id="bottomads">
  <div data-text-ad="1">
    <a href="https://cheaproof.com/"><div role="heading">Cheap Roof Quotes</div><span>cheaproof.com</span></a>
  </div>
</div>
</body></html>`;

describe("parseGoogleSerp", () => {
  const serp = parseGoogleSerp(SERP, PAGE_URL);

  it("reads the query and is not blocked", () => {
    expect(serp.query).toBe("roofing contractor dallas tx");
    expect(serp.blocked).toBe(false);
  });

  it("separates organic results from ads, unwraps redirects, strips tracking and dedupes", () => {
    expect(serp.organic.map((r) => r.url)).toEqual([
      "https://www.yelp.com/search?find_desc=roofing",
      "https://www.bestroofs.com/",
      "https://www.acmeroofing.com/about",
      "https://organic-with-tracking.com/",
    ]);
    expect(serp.organic[1]).toMatchObject({ position: 2, title: "Best Roofs Dallas | Roofing Contractor", displayUrl: "www.bestroofs.com" });
  });

  it("never treats an organic result as an ad because of an ad-tracking URL", () => {
    expect(serp.organic.find((r) => r.title === "Organic With Ad URL")).toBeTruthy();
    expect(serp.sponsored.some((s) => s.headline === "Organic With Ad URL")).toBe(false);
  });

  it("VERIFIED needs a label tied to the unit or the region header; otherwise UNKNOWN", () => {
    expect(serp.sponsored).toHaveLength(3);
    const [acme, bright, cheap] = serp.sponsored;
    expect(acme).toMatchObject({
      status: "VERIFIED",
      labelText: "Sponsored",
      verificationMethod: "serp_ad_region_header_label:Sponsored",
      region: "top",
      advertiserName: "Acme Roofing",
      headline: "Dallas Roof Repair - Free Estimates Today",
      landingPageUrl: "https://www.acmeroofing.com/landing",
      displayUrl: "https://www.acmeroofing.com",
    });
    expect(acme.description).toContain("Licensed and insured");
    expect(acme.evidenceHtml).toContain("data-text-ad");
    expect(bright.landingPageUrl).toBe("https://brightroofs.com/dallas");
    expect(cheap).toMatchObject({ status: "UNKNOWN", region: "bottom", verificationMethod: "serp_ad_container_without_label", labelText: null });
    expect(serp.warnings.join()).toMatch(/1 ad unit\(s\).*UNKNOWN/);
  });

  it("ties a per-ad label to its own unit only", () => {
    const page = `<body><div id="tads">
      <div data-text-ad="1"><span>Sponsored</span><a href="https://a-co.com/"><div role="heading">A Co</div></a></div>
      <div data-text-ad="1"><a href="https://b-co.com/"><div role="heading">B Co</div></a></div>
    </div></body>`;
    const [a, b] = parseGoogleSerp(page, PAGE_URL).sponsored;
    expect(a).toMatchObject({ status: "VERIFIED", verificationMethod: "serp_ad_unit_label:Sponsored" });
    // The label inside A is not a region header, so it says nothing about B.
    expect(b).toMatchObject({ status: "UNKNOWN" });
  });

  it("reads mobile-style organic headings (role=heading, aria-level=3)", () => {
    const page = `<body><div id="rso"><div><a href="https://mobile-roofer.com/"><div role="heading" aria-level="3">Mobile Roofer</div></a></div></div></body>`;
    expect(parseGoogleSerp(page, PAGE_URL).organic[0]).toMatchObject({ title: "Mobile Roofer", url: "https://mobile-roofer.com/" });
  });

  it("parses local-pack places from visible data only", () => {
    const page = `<body><div id="rso">
      <div data-cid="111"><div role="heading">Lone Star Roofing</div><span>4.8 (1.2K) · Roofing contractor</span>
        <span>Dallas, TX · (214) 555-0123</span><a href="https://lonestarroof.com/?utm_source=gmb" aria-label="Website">Website</a>
        <div data-cid="111"><span>duplicate inner</span></div></div>
      <div data-cid="222"><div role="heading">No Site Roofing</div><span>5.0 (12)</span><a href="https://www.google.com/maps/dir/x">Directions</a></div>
    </div></body>`;
    const serp = parseGoogleSerp(page, PAGE_URL);
    expect(serp.local).toHaveLength(2);
    expect(serp.local[0]).toMatchObject({ name: "Lone Star Roofing", website: "https://lonestarroof.com/", phone: "+12145550123", rating: 4.8, reviewCount: 1200, cid: "111" });
    expect(serp.local[1]).toMatchObject({ name: "No Site Roofing", website: null, phone: null, rating: 5, reviewCount: 12 });
    // Local places are not double-counted as organic results.
    expect(serp.organic).toHaveLength(0);
  });

  it("detects Google's CAPTCHA page", () => {
    const blocked = parseGoogleSerp("<body>Our systems have detected unusual traffic from your computer network.</body>", "https://www.google.com/sorry/index?continue=x");
    expect(blocked.blocked).toBe(true);
    expect(blocked.organic).toHaveLength(0);
  });

  it("warns on unexpected structures instead of guessing", () => {
    expect(parseGoogleSerp("<body><p>hi</p></body>", PAGE_URL).warnings.join()).toMatch(/no results/);
    const broken = parseGoogleSerp("<div id=rso><a href='https://x.com'><h3>Unclosed", PAGE_URL);
    expect(broken.organic[0]?.url).toBe("https://x.com/");
    expect(parseGoogleSerp("<body></body>", "https://example.com/search?q=a").warnings.join()).toMatch(/not a Google page/);
  });
});

describe("URL helpers", () => {
  it("unwraps redirect links and drops Google's own pages", () => {
    expect(resolveGoogleHref("/url?q=https://x.com/a&sa=U")).toBe("https://x.com/a");
    expect(resolveGoogleHref("https://www.google.com/maps/place/x")).toBeNull();
    expect(resolveGoogleHref("javascript:void(0)")).toBeNull();
  });

  it("strips only tracking parameters", () => {
    expect(stripTracking("https://a.com/p?id=7&utm_source=g&gclid=1&srsltid=2#top")).toBe("https://a.com/p?id=7");
  });
});

describe("candidatesFromSerp", () => {
  const candidates = candidatesFromSerp(parseGoogleSerp(SERP, PAGE_URL));
  const byKey = (type: string, pos: number) => candidates.find((c) => c.sourceType === type && c.position === pos)!;

  it("puts ads first and derives domain, homepage and name", () => {
    expect(candidates[0]).toMatchObject({
      sourceType: "GOOGLE_SEARCH_SPONSORED",
      domain: "acmeroofing.com",
      website: "https://www.acmeroofing.com",
      companyName: "Acme Roofing",
      skipReason: null,
    });
  });

  it("skips directories and repeats of a domain already on the page, keeping the observation", () => {
    expect(byKey("ORGANIC_SEARCH", 1).skipReason).toMatch(/directory/);
    expect(byKey("ORGANIC_SEARCH", 2)).toMatchObject({ domain: "bestroofs.com", companyName: "Best Roofs Dallas", skipReason: null });
    expect(byKey("ORGANIC_SEARCH", 3).skipReason).toMatch(/same domain/);
  });

  it("turns local places into candidates with the visible phone; no website → skipped", () => {
    const page = `<body><div data-cid="1"><div role="heading">Lone Star</div><span>(214) 555-0123</span><a href="https://lonestar.com/" aria-label="Website">Website</a></div>
      <div data-cid="2"><div role="heading">No Site</div></div></body>`;
    const [a, b] = candidatesFromSerp(parseGoogleSerp(page, PAGE_URL));
    expect(a).toMatchObject({ sourceType: "GOOGLE_LOCAL_PACK", domain: "lonestar.com", phone: "+12145550123", companyName: "Lone Star", skipReason: null });
    expect(b.skipReason).toBe("no website link shown for this place");
  });

  it("nameFromTitle and directory matching", () => {
    expect(nameFromTitle("Acme Roofing – Dallas Roofer")).toBe("Acme Roofing");
    expect(isDirectoryDomain("m.yelp.com")).toBe(true);
    expect(isDirectoryDomain("notyelp.com")).toBe(false);
    expect(isDirectoryDomain("acmeroofing.com")).toBe(false);
    expect(isDirectoryDomain("homedepot.com")).toBe(false);
  });
});
