import * as cheerio from "cheerio";
import { describe, expect, it } from "vitest";
import { classifyPage, discoverLinks, normalizeCrawlUrl, parseSitemapLocs } from "../../src/modules/discovery/crawler/links";

const BASE = "https://www.acme.com/";

describe("normalizeCrawlUrl", () => {
  it("resolves relative links, strips hash and query, keeps same site", () => {
    expect(normalizeCrawlUrl("/contact/?utm=x#form", BASE, "www.acme.com")).toBe("https://www.acme.com/contact");
    expect(normalizeCrawlUrl("https://acme.com/about", BASE, "www.acme.com")).toBe("https://acme.com/about");
  });

  it("rejects other sites, non-http schemes, files and endless URL spaces", () => {
    expect(normalizeCrawlUrl("https://other.com/contact", BASE, "www.acme.com")).toBeNull();
    expect(normalizeCrawlUrl("mailto:a@acme.com", BASE, "www.acme.com")).toBeNull();
    expect(normalizeCrawlUrl("/brochure.pdf", BASE, "www.acme.com")).toBeNull();
    expect(normalizeCrawlUrl("/blog/2021/03/post", BASE, "www.acme.com")).toBeNull();
    expect(normalizeCrawlUrl("/cart", BASE, "www.acme.com")).toBeNull();
    expect(normalizeCrawlUrl("/tag/roofing", BASE, "www.acme.com")).toBeNull();
  });
});

describe("classifyPage", () => {
  it("ranks contact over about over services over other", () => {
    const contact = classifyPage("https://acme.com/contact-us");
    const about = classifyPage("https://acme.com/about");
    const services = classifyPage("https://acme.com/services");
    const other = classifyPage("https://acme.com/gallery");
    expect(contact.kind).toBe("contact");
    expect(contact.priority).toBeGreaterThan(about.priority);
    expect(about.priority).toBeGreaterThan(services.priority);
    expect(services.priority).toBeGreaterThan(other.priority);
    expect(classifyPage("https://acme.com/").kind).toBe("home");
  });

  it("uses link text when the path is opaque", () => {
    expect(classifyPage("https://acme.com/p/12", "Get in touch").kind).toBe("contact");
  });
});

describe("discoverLinks", () => {
  it("dedupes, skips nofollow and keeps the highest priority per URL", () => {
    const $ = cheerio.load(`
      <a href="/contact">Contact</a><a href="/contact#x">Reach us</a>
      <a href="/login" >Login</a><a rel="nofollow" href="/about">About</a>
      <a href="https://facebook.com/acme">FB</a><a href="/services">Services</a>`);
    const links = discoverLinks($, BASE, "www.acme.com");
    expect(links.map((l) => l.url).sort()).toEqual(["https://www.acme.com/contact", "https://www.acme.com/services"]);
  });
});

describe("parseSitemapLocs", () => {
  it("reads urlsets and sitemap indexes", () => {
    expect(parseSitemapLocs("<urlset><url><loc> https://a.com/x?a=1&amp;b=2 </loc></url></urlset>").urls).toEqual([
      "https://a.com/x?a=1&b=2",
    ]);
    expect(parseSitemapLocs("<sitemapindex><sitemap><loc>https://a.com/s1.xml</loc></sitemap></sitemapindex>").childSitemaps).toEqual([
      "https://a.com/s1.xml",
    ]);
  });
});
