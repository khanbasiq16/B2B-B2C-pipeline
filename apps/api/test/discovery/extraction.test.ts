import * as cheerio from "cheerio";
import { describe, expect, it } from "vitest";
import { decodeCfEmail, extractEmails, isUsableContactEmail, pickPrimaryEmail } from "../../src/modules/discovery/extraction/emails";
import { extractPhones, normalizePhone } from "../../src/modules/discovery/extraction/phones";
import { classifySocialUrl, extractSocialProfiles } from "../../src/modules/discovery/extraction/social";
import { extractMetadata } from "../../src/modules/discovery/extraction/metadata";

/** Encodes an address the way Cloudflare's email protection does. */
function cfEncode(email: string, key = 0x42): string {
  return [key, ...[...email].map((c) => c.charCodeAt(0) ^ key)].map((n) => n.toString(16).padStart(2, "0")).join("");
}

describe("email extraction", () => {
  it("finds mailto, text, Cloudflare-protected and obfuscated addresses", () => {
    const $ = cheerio.load(`<body>
      <a href="mailto:Info@Acme.com?subject=Hi">Email us</a>
      <p>Sales: sales@acme.com</p>
      <span class="__cf_email__" data-cfemail="${cfEncode("office@acme.com")}">[email&#160;protected]</span>
      <p>Write to jobs [at] acme [dot] com</p>
    </body>`);
    const found = Object.fromEntries(extractEmails($).map((e) => [e.email, e.method]));
    expect(found).toMatchObject({
      "info@acme.com": "mailto",
      "sales@acme.com": "text",
      "office@acme.com": "cfemail",
      "jobs@acme.com": "deobfuscated",
    });
  });

  it("drops image file names, placeholders, tracking hashes and no-reply inboxes", () => {
    expect(isUsableContactEmail("logo@2x.png")).toBe(false);
    expect(isUsableContactEmail("you@example.com")).toBe(false);
    expect(isUsableContactEmail("0123456789abcdef0123456789abcdef@sentry.io")).toBe(false);
    expect(isUsableContactEmail("noreply@acme.com")).toBe(false);
    expect(isUsableContactEmail("info@acme.com")).toBe(true);
  });

  it("decodes data-cfemail", () => {
    expect(decodeCfEmail(cfEncode("a@b.co"))).toBe("a@b.co");
    expect(decodeCfEmail("zz")).toBeNull();
  });

  it("prefers on-domain role inboxes", () => {
    expect(pickPrimaryEmail(["owner@gmail.com", "sales@acme.com", "info@acme.com"], "acme.com")).toBe("info@acme.com");
    expect(pickPrimaryEmail(["owner@gmail.com"], "acme.com")).toBe("owner@gmail.com");
    expect(pickPrimaryEmail([], "acme.com")).toBeNull();
  });
});

describe("phone extraction", () => {
  it("normalizes tel: links and text numbers to E.164, ignoring non-phones", () => {
    const $ = cheerio.load(`<body>
      <a href="tel:+1-214-555-0123">Call</a>
      <p>Office (972) 555-0188 · Est. 1998 · ZIP 75201 · $2,499</p>
      <script>var id = "2145550199";</script>
    </body>`);
    const phones = extractPhones($);
    expect(phones.map((p) => p.e164).sort()).toEqual(["+12145550123", "+19725550188"]);
    expect(phones.find((p) => p.e164 === "+19725550188")?.original).toBe("(972) 555-0188");
  });

  it("normalizePhone returns null for invalid input", () => {
    expect(normalizePhone("214.555.0123")).toBe("+12145550123");
    expect(normalizePhone("12345")).toBeNull();
    expect(normalizePhone(null)).toBeNull();
  });
});

describe("social extraction", () => {
  it("keeps profile URLs and ignores share links", () => {
    expect(classifySocialUrl("https://www.facebook.com/AcmeRoofing/?ref=1")).toEqual({ network: "facebook", url: "https://facebook.com/AcmeRoofing" });
    expect(classifySocialUrl("https://www.facebook.com/sharer/sharer.php?u=x")).toBeNull();
    expect(classifySocialUrl("https://www.linkedin.com/company/acme/about")).toEqual({ network: "linkedin", url: "https://linkedin.com/company/acme" });
    expect(classifySocialUrl("https://www.instagram.com/p/abc123")).toBeNull();
    expect(classifySocialUrl("https://twitter.com/intent/tweet?text=x")).toBeNull();
  });

  it("takes the first profile per network from a page", () => {
    const $ = cheerio.load(`<a href="https://instagram.com/acme">IG</a><a href="https://instagram.com/other">IG2</a><a href="https://www.youtube.com/@acme">YT</a>`);
    expect(extractSocialProfiles($, "https://acme.com/")).toEqual({ instagram: "https://instagram.com/acme", youtube: "https://youtube.com/@acme" });
  });
});

describe("metadata", () => {
  it("reads schema.org LocalBusiness data, including @graph", () => {
    const $ = cheerio.load(`<head><title>Acme Roofing | Dallas</title>
      <meta name="description" content="Roof repair in Dallas">
      <meta property="og:site_name" content="Acme Roofing">
      <script type="application/ld+json">{"@graph":[{"@type":"WebSite","name":"x"},{"@type":"RoofingContractor","name":"Acme Roofing LLC","telephone":"+1 214 555 0123","email":"mailto:info@acme.com","address":{"@type":"PostalAddress","streetAddress":"1 Main St","addressLocality":"Dallas","addressRegion":"TX","addressCountry":"US"}}]}</script>
      <script type="application/ld+json">{not json</script></head>`);
    const meta = extractMetadata($);
    expect(meta.title).toBe("Acme Roofing | Dallas");
    expect(meta.metaDescription).toBe("Roof repair in Dallas");
    expect(meta.siteName).toBe("Acme Roofing");
    expect(meta.structured).toHaveLength(1);
    expect(meta.structured[0]).toMatchObject({
      name: "Acme Roofing LLC",
      email: "info@acme.com",
      address: { street: "1 Main St", city: "Dallas", state: "TX", country: "US" },
    });
  });
});

describe("extraction hardening", () => {
  it("ignores addresses inside scripts, styles, templates and noscript", () => {
    const $ = cheerio.load(`<body>
      <script>window.cfg = { support: "widget@thirdparty-chat.io" };</script>
      <style>/* a@b.co */</style><template><p>tpl@acme.com</p></template><noscript>ns@acme.com</noscript>
      <p>Visible: hello@acme.com</p></body>`);
    expect(extractEmails($).map((e) => e.email)).toEqual(["hello@acme.com"]);
  });

  it("copes with malformed HTML", () => {
    const $ = cheerio.load(`<body><div><p>Call <a href="tel:2145550123">us<p>or mail <a href=mailto:info@acme.com>info`);
    expect(extractEmails($).map((e) => e.email)).toContain("info@acme.com");
    expect(extractPhones($).map((p) => p.e164)).toContain("+12145550123");
  });
});

describe("adjacent elements", () => {
  it("does not glue neighbouring text into emails or phones", () => {
    const $ = cheerio.load(`<body><span>info@acme.com</span><span>Call</span><span>(214) 555-0123</span><span>Today</span></body>`);
    expect(extractEmails($).map((e) => e.email)).toEqual(["info@acme.com"]);
    expect(extractPhones($).map((p) => p.e164)).toEqual(["+12145550123"]);
  });
});
