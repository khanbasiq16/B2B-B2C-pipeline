import { describe, expect, it } from "vitest";
import { isAllowed, parseRobotsTxt, policyFromResponse, productToken } from "../../src/modules/discovery/crawler/robots";

const UA = "LeadDiscoveryBot/1.0 (+info)";

describe("robots.txt", () => {
  it("derives the product token from the user agent", () => {
    expect(productToken(UA)).toBe("leaddiscoverybot");
  });

  it("applies the * group when no specific group exists", () => {
    const p = parseRobotsTxt("User-agent: *\nDisallow: /private\nAllow: /private/contact", UA);
    expect(isAllowed(p, "https://a.com/")).toBe(true);
    expect(isAllowed(p, "https://a.com/private/x")).toBe(false);
    // Longest match wins.
    expect(isAllowed(p, "https://a.com/private/contact")).toBe(true);
  });

  it("prefers the group for our product token over *", () => {
    const p = parseRobotsTxt(
      "User-agent: *\nDisallow: /\n\nUser-agent: LeadDiscoveryBot\nDisallow: /admin\nCrawl-delay: 4",
      UA
    );
    expect(isAllowed(p, "https://a.com/contact")).toBe(true);
    expect(isAllowed(p, "https://a.com/admin")).toBe(false);
    expect(p.crawlDelaySeconds).toBe(4);
  });

  it("supports * and $ wildcards", () => {
    const p = parseRobotsTxt("User-agent: *\nDisallow: /*.pdf$\nDisallow: /*?sort=", UA);
    expect(isAllowed(p, "https://a.com/file.pdf")).toBe(false);
    expect(isAllowed(p, "https://a.com/file.pdf.html")).toBe(true);
    expect(isAllowed(p, "https://a.com/list?sort=asc")).toBe(false);
  });

  it("treats an empty Disallow as allow-all and collects sitemaps", () => {
    const p = parseRobotsTxt("Sitemap: https://a.com/sitemap.xml\nUser-agent: *\nDisallow:", UA);
    expect(isAllowed(p, "https://a.com/anything")).toBe(true);
    expect(p.sitemaps).toEqual(["https://a.com/sitemap.xml"]);
  });

  it("maps fetch outcomes per RFC 9309", () => {
    expect(isAllowed(policyFromResponse(404, null, UA), "https://a.com/x")).toBe(true);
    expect(isAllowed(policyFromResponse(503, null, UA), "https://a.com/x")).toBe(false);
    expect(isAllowed(policyFromResponse(null, null, UA), "https://a.com/x")).toBe(false);
  });
});
