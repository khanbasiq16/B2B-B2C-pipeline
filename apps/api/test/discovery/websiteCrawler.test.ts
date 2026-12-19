import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { crawlWebsite, defaultIO, type CrawlConfig } from "../../src/modules/discovery/crawler/websiteCrawler";
import { leadUpdateFromCrawl } from "../../src/modules/discovery/crawler/leadMerge";

// A small real HTTP site on localhost, crawled through the real fetcher.
const pages: Record<string, { status?: number; type?: string; body: string }> = {
  "/robots.txt": { type: "text/plain", body: "User-agent: *\nDisallow: /private\n" },
  "/": {
    body: `<html><head><title>Acme Roofing | Dallas Roofer</title>
      <meta name="description" content="Roof repair and replacement in Dallas, TX.">
      <script type="application/ld+json">{"@type":"RoofingContractor","name":"Acme Roofing","address":{"streetAddress":"1 Main St","addressLocality":"Dallas","addressRegion":"TX"}}</script>
      </head><body>
      <nav><a href="/contact">Contact</a> <a href="/about-us">About</a> <a href="/private/admin">Admin</a>
      <a href="/blog/2020/01/old-post">Old</a> <a href="/brochure.pdf">PDF</a> <a href="https://elsewhere.com/">Partner</a>
      <a href="https://www.facebook.com/acmeroofing">Facebook</a></nav>
      <p>${"We fix roofs across Dallas. ".repeat(30)}</p></body></html>`,
  },
  "/contact": {
    body: `<html><body><h1>Contact</h1><a href="mailto:info@acme-roof.test">info@acme-roof.test</a>
      <a href="tel:+12145550123">(214) 555-0123</a><p>Owner: owner@gmail.com</p><a href="/services">Services</a></body></html>`,
  },
  "/about-us": { body: `<html><body><p>About Acme. Linkedin: <a href="https://www.linkedin.com/company/acme-roofing">LI</a></p></body></html>` },
  "/services": { body: `<html><body><p>Roof repair, gutters.</p></body></html>` },
  "/private/admin": { body: `<html><body>secret@acme-roof.test</body></html>` },
};

let server: http.Server;
let base: string;
const requested: string[] = [];

beforeAll(async () => {
  server = http.createServer((req, res) => {
    requested.push(req.url ?? "");
    const page = pages[req.url ?? ""];
    if (!page) {
      res.writeHead(404, { "content-type": "text/html" }).end("<h1>Not found</h1>");
      return;
    }
    res.writeHead(page.status ?? 200, { "content-type": page.type ?? "text/html; charset=utf-8" }).end(page.body);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>((r) => server.close(() => r())));

const cfg: CrawlConfig = {
  userAgent: "LeadDiscoveryBot/1.0 (test)",
  maxDepth: 2,
  maxPages: 8,
  timeoutMs: 5000,
  maxHtmlBytes: 1_000_000,
  delayMs: 0,
  browserFallback: false,
};

describe("crawlWebsite (local HTTP site)", () => {
  it("crawls prioritized internal pages, respects robots.txt and extracts contacts with provenance", async () => {
    const result = await crawlWebsite(`${base}/`, cfg);
    expect(result.status).toBe("COMPLETED");

    // robots.txt-disallowed and filtered URLs are never requested.
    expect(requested).not.toContain("/private/admin");
    expect(requested).not.toContain("/brochure.pdf");
    expect(requested).not.toContain("/blog/2020/01/old-post");

    const fetched = result.pages.filter((p) => p.status === 200).map((p) => new URL(p.url).pathname);
    expect(fetched[0]).toBe("/");
    expect(fetched[1]).toBe("/contact"); // contact is crawled first
    expect(fetched).toEqual(expect.arrayContaining(["/about-us", "/services"]));

    expect(result.primaryEmail).toBe("info@acme-roof.test");
    expect(result.emails.find((e) => e.email === "info@acme-roof.test")).toMatchObject({ method: "mailto", sourcePage: `${base}/contact` });
    expect(result.emails.map((e) => e.email)).not.toContain("secret@acme-roof.test");
    expect(result.primaryPhone).toBe("+12145550123");
    expect(result.social).toMatchObject({
      facebook: "https://facebook.com/acmeroofing",
      linkedin: "https://linkedin.com/company/acme-roofing",
    });
    expect(result.contactPageUrl).toBe(`${base}/contact`);
    expect(result.businessName).toBe("Acme Roofing");
    expect(result.description).toBe("Roof repair and replacement in Dallas, TX.");
    expect(result.address).toMatchObject({ city: "Dallas", state: "TX" });
  });

  it("stops at maxPages", async () => {
    const result = await crawlWebsite(`${base}/`, { ...cfg, maxPages: 2 });
    expect(result.pages).toHaveLength(2);
  });

  it("reports BLOCKED_BY_ROBOTS when the site disallows everything", async () => {
    pages["/robots.txt"] = { type: "text/plain", body: "User-agent: *\nDisallow: /\n" };
    try {
      const result = await crawlWebsite(`${base}/`, cfg);
      expect(result.status).toBe("BLOCKED_BY_ROBOTS");
      expect(result.pages).toHaveLength(0);
    } finally {
      pages["/robots.txt"] = { type: "text/plain", body: "User-agent: *\nDisallow: /private\n" };
    }
  });

  it("fails cleanly when the site is unreachable", async () => {
    const result = await crawlWebsite("http://127.0.0.1:9/", { ...cfg, timeoutMs: 2000 }, defaultIO({ ...cfg, timeoutMs: 2000 }));
    // robots.txt unreachable → treated as disallow-all (RFC 9309).
    expect(result.status).toBe("BLOCKED_BY_ROBOTS");
  });
});

describe("leadUpdateFromCrawl", () => {
  it("fills blanks only and replaces a search-derived name", async () => {
    const result = await crawlWebsite(`${base}/`, cfg);
    const lead = { email: "existing@x.com", phone: null, facebook: null, instagram: null, linkedin: null, contactPageUrl: null, address: null, city: null, state: null, country: null, source: "google_search", companyName: "Acme Roofing | Dallas" } as any;
    const update = leadUpdateFromCrawl(lead, result);
    expect(update.email).toBeUndefined();
    expect(update.phone).toBe("+12145550123");
    expect(update.companyName).toBe("Acme Roofing");
    expect(update.city).toBe("Dallas");
    const apifyLead = { ...lead, source: "apify" };
    expect(leadUpdateFromCrawl(apifyLead, result).companyName).toBeUndefined();
  });
});

describe("crawler edge cases", () => {
  function serve(handler: http.RequestListener): Promise<{ url: string; close: () => Promise<void> }> {
    const s = http.createServer(handler);
    return new Promise((resolve) =>
      s.listen(0, "127.0.0.1", () =>
        resolve({ url: `http://127.0.0.1:${(s.address() as AddressInfo).port}`, close: () => new Promise<void>((r) => s.close(() => r())) })
      )
    );
  }

  it("follows same-site redirects and reports the final URL", async () => {
    const site = await serve((req, res) => {
      if (req.url === "/robots.txt") return res.writeHead(404).end();
      if (req.url === "/") return res.writeHead(301, { location: "/home" }).end();
      res.writeHead(200, { "content-type": "text/html" }).end(`<body><a href="mailto:a@redirect-co.test">a</a>${"x ".repeat(200)}</body>`);
    });
    try {
      const r = await crawlWebsite(`${site.url}/`, cfg);
      expect(r.status).toBe("COMPLETED");
      expect(r.finalUrl).toBe(`${site.url}/home`);
      expect(r.primaryEmail).toBe("a@redirect-co.test");
    } finally {
      await site.close();
    }
  });

  it("does not read non-HTML responses", async () => {
    const site = await serve((req, res) => {
      if (req.url === "/robots.txt") return res.writeHead(404).end();
      res.writeHead(200, { "content-type": "application/pdf" }).end("%PDF-1.4 info@pdf-only.test");
    });
    try {
      const r = await crawlWebsite(`${site.url}/`, cfg);
      expect(r.status).toBe("FAILED");
      expect(r.pages[0].error).toMatch(/not HTML/);
      expect(r.emails).toHaveLength(0);
    } finally {
      await site.close();
    }
  });

  it("times out slow pages", async () => {
    const site = await serve((req, res) => {
      if (req.url === "/robots.txt") return res.writeHead(404).end();
      setTimeout(() => res.writeHead(200, { "content-type": "text/html" }).end("<p>late</p>"), 3000);
    });
    try {
      const r = await crawlWebsite(`${site.url}/`, { ...cfg, timeoutMs: 300 });
      expect(r.status).toBe("FAILED");
      expect(r.error).toMatch(/timed out/);
    } finally {
      await site.close();
    }
  });

  it("rejects invalid URLs without throwing", async () => {
    const r = await crawlWebsite("http://exa mple.com", cfg);
    expect(r.status).toBe("FAILED");
    expect(r.error).toBe("invalid URL");
  });

  it("caps response size", async () => {
    const site = await serve((req, res) => {
      if (req.url === "/robots.txt") return res.writeHead(404).end();
      res.writeHead(200, { "content-type": "text/html" }).end(`<body>${"a".repeat(50_000)}<a href="mailto:tail@big-co.test">x</a></body>`);
    });
    try {
      const r = await crawlWebsite(`${site.url}/`, { ...cfg, maxHtmlBytes: 10_000 });
      expect(r.emails.map((e) => e.email)).not.toContain("tail@big-co.test");
    } finally {
      await site.close();
    }
  });
});

describe("common contact/about probes", () => {
  it("probes /contact only when the homepage links no contact page, and /contact-us only after a 404", async () => {
    const hits: string[] = [];
    const s = http.createServer((req, res) => {
      hits.push(req.url ?? "");
      if (req.url === "/robots.txt") return res.writeHead(404).end();
      if (req.url === "/") return res.writeHead(200, { "content-type": "text/html" }).end(`<body>${"words ".repeat(100)}<a href="/about">About</a></body>`);
      if (req.url === "/contact-us") return res.writeHead(200, { "content-type": "text/html" }).end(`<a href="mailto:hi@probe-co.test">hi</a>`);
      if (req.url === "/about") return res.writeHead(200, { "content-type": "text/html" }).end("<p>about</p>");
      res.writeHead(404).end();
    });
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
    try {
      const r = await crawlWebsite(`http://127.0.0.1:${(s.address() as AddressInfo).port}/`, { ...cfg, maxPages: 5 });
      expect(hits).toContain("/contact");
      expect(hits).toContain("/contact-us");
      expect(hits).not.toContain("/about-us"); // /about is linked, so no about probe
      expect(r.primaryEmail).toBe("hi@probe-co.test");
    } finally {
      await new Promise<void>((res) => s.close(() => res()));
    }
  });
});
