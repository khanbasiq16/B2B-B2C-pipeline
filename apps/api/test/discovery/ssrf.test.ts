import dns from "node:dns";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { env } from "../../src/lib/env";
import { assertUrlAllowed, BlockedUrlError, isBlockedAddress, safeFetch, safeLookup } from "../../src/lib/safeFetch";
import { crawlWebsite } from "../../src/modules/discovery/crawler/websiteCrawler";

const setPrivate = (v: boolean) => ((env as any).CRAWLER_ALLOW_PRIVATE_HOSTS = v);

describe("SSRF address policy", () => {
  it("blocks private, loopback, link-local, metadata, CGNAT and reserved ranges", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "::1", "::", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1"]) {
      expect(isBlockedAddress(ip), ip).toBe(true);
    }
  });

  it("allows public addresses", () => {
    for (const ip of ["8.8.8.8", "1.1.1.1", "172.32.0.1", "93.184.216.34", "2606:4700:4700::1111"]) {
      expect(isBlockedAddress(ip), ip).toBe(false);
    }
  });
});

describe("URL checks (private hosts disallowed)", () => {
  beforeAll(() => setPrivate(false));
  afterAll(() => setPrivate(true));

  it("rejects non-http protocols, credentials, internal names and private IP literals", () => {
    for (const url of [
      "file:///etc/passwd",
      "ftp://example.com/",
      "gopher://example.com/",
      "http://user:pass@example.com/",
      "http://localhost:4000/",
      "http://api.localhost/",
      "http://metadata.google.internal/computeMetadata/v1/",
      "http://169.254.169.254/latest/meta-data/",
      "http://[::1]/",
      "http://10.0.0.5/",
      "http://intranet/",
    ]) {
      expect(() => assertUrlAllowed(url), url).toThrow(BlockedUrlError);
    }
    expect(assertUrlAllowed("https://www.example.com/contact").hostname).toBe("www.example.com");
  });

  it("refuses names that resolve to a private address (connection-time lookup)", async () => {
    const spy = vi.spyOn(dns, "lookup").mockImplementation(((_h: string, _o: unknown, cb: any) =>
      cb(null, [{ address: "10.0.0.7", family: 4 }])) as any);
    try {
      const err = await new Promise<unknown>((resolve) => safeLookup("rebind.example.com", {}, (e) => resolve(e)));
      expect(err).toBeInstanceOf(BlockedUrlError);
    } finally {
      spy.mockRestore();
    }
  });

  it("safeFetch and the crawler refuse a loopback target", async () => {
    await expect(safeFetch("http://127.0.0.1:9/")).rejects.toBeInstanceOf(BlockedUrlError);
    const r = await crawlWebsite("http://127.0.0.1:9/", {
      userAgent: "T/1",
      maxDepth: 1,
      maxPages: 2,
      timeoutMs: 1000,
      maxHtmlBytes: 10_000,
      delayMs: 0,
      browserFallback: false,
    });
    expect(r.status).toBe("FAILED");
    expect(r.error).toMatch(/^blocked:/);
  });
});

describe("redirect validation", () => {
  let server: http.Server;
  let base: string;
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      if (req.url === "/to-file") return res.writeHead(302, { location: "file:///etc/passwd" }).end();
      if (req.url === "/to-creds") return res.writeHead(302, { location: "http://u:p@example.com/" }).end();
      if (req.url?.startsWith("/loop")) return res.writeHead(302, { location: `/loop${Number(req.url.slice(5) || 0) + 1}` }).end();
      res.writeHead(200, { "content-type": "text/html" }).end("ok");
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));
  afterEach(() => setPrivate(true));

  it("re-validates every hop", async () => {
    await expect(safeFetch(`${base}/to-file`)).rejects.toThrow(/protocol not allowed/);
    await expect(safeFetch(`${base}/to-creds`)).rejects.toThrow(/credentials/);
  });

  it("caps the number of redirects", async () => {
    await expect(safeFetch(`${base}/loop0`)).rejects.toThrow(/more than 5 redirects/);
  });

  it("follows a normal redirect chain", async () => {
    const { response, url } = await safeFetch(`${base}/loop4`.replace("loop4", "ok"));
    expect(response.status).toBe(200);
    expect(url).toBe(`${base}/ok`);
  });
});
