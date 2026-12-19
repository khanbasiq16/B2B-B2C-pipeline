import crypto from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { e164ToJid, jidToE164, toE164, whatsappFromLink } from "../../src/modules/whatsapp/phone";
import { isOptOutText } from "../../src/modules/whatsapp/consent";
import { decideOnClose, DISCONNECT, mapBaileysStatus } from "../../src/modules/whatsapp/baileysManager";
import { mapCloudStatus, verifyWebhookSignature } from "../../src/modules/whatsapp/cloudApi";
import { buildPitchPrompt, validatePitch } from "../../src/modules/outreach/pitch";
import { missingPitchFields, defaultOutreachProfile } from "../../src/services/outreachProfile";
import { crawlWebsite, type CrawlConfig } from "../../src/modules/discovery/crawler/websiteCrawler";

const profile = {
  id: "p1",
  createdAt: new Date(),
  updatedAt: new Date(),
  ...defaultOutreachProfile(),
  fullName: "Sara Khan",
  companyName: "Northwind Packaging",
  companyWebsiteUrl: "https://northwind-pack.test",
  senderEmail: "sara@northwind-pack.test",
  whatWeDo: "We make custom corrugated boxes",
  servicesOffered: "Shipping boxes, retail packaging",
  valueProposition: "Small minimum orders with 10-day delivery",
};
const lead = { companyName: "Acme Leather", website: "https://acme-leather.test", category: "Leather goods" };

describe("WhatsApp numbers", () => {
  it("only treats click-to-chat links as WhatsApp numbers", () => {
    expect(whatsappFromLink("https://wa.me/923001234567")).toBe("+923001234567");
    expect(whatsappFromLink("https://api.whatsapp.com/send?phone=14155550100&text=hi")).toBe("+14155550100");
    expect(whatsappFromLink("whatsapp://send?phone=447911123456")).toBe("+447911123456");
    expect(whatsappFromLink("tel:+923001234567")).toBeNull();
    expect(whatsappFromLink("https://wa.me/")).toBeNull();
    expect(whatsappFromLink("https://wa.me/123")).toBeNull();
    expect(whatsappFromLink("https://example.com/wa.me/923001234567")).toBeNull();
  });

  it("normalizes numbers and JIDs without inventing a country", () => {
    expect(toE164("+92 300 1234567")).toBe("+923001234567");
    expect(toE164("0300 1234567", "PK")).toBe("+923001234567");
    expect(toE164("not a number")).toBeNull();
    expect(e164ToJid("+923001234567")).toBe("923001234567@s.whatsapp.net");
    expect(jidToE164("923001234567:12@s.whatsapp.net")).toBe("+923001234567");
    expect(jidToE164("120363021234567890@g.us")).toBeNull();
    expect(jidToE164("abc@lid")).toBeNull();
  });

  it("recognises opt-out replies only as whole messages", () => {
    for (const t of ["STOP", "stop.", " Unsubscribe ", "opt out"]) expect(isOptOutText(t)).toBe(true);
    for (const t of ["please don't stop", "stopwatch", "", null]) expect(isOptOutText(t as string)).toBe(false);
  });

  it("extracts wa.me links from a crawled site, with the source page", async () => {
    const server = http.createServer((req, res) => {
      if (req.url === "/robots.txt") return res.writeHead(200, { "content-type": "text/plain" }).end("User-agent: *\nAllow: /\n");
      if (req.url === "/") {
        return res
          .writeHead(200, { "content-type": "text/html" })
          .end(`<html><body><a href="/contact">Contact</a><p>${"Leather jackets made in our workshop. ".repeat(20)}</p></body></html>`);
      }
      if (req.url === "/contact") {
        return res
          .writeHead(200, { "content-type": "text/html" })
          .end(`<html><body><a href="tel:+12125550123">Call</a> <a href="https://wa.me/12125550188">Chat on WhatsApp</a></body></html>`);
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const cfg: CrawlConfig = { userAgent: "test", maxDepth: 1, maxPages: 4, timeoutMs: 3000, maxHtmlBytes: 500_000, delayMs: 0, browserFallback: false, defaultCountry: "US" };
    try {
      const r = await crawlWebsite(`${base}/`, cfg);
      expect(r.whatsapp).toEqual([{ e164: "+12125550188", href: "https://wa.me/12125550188", sourcePage: `${base}/contact` }]);
      // The plain phone number is a phone, not a WhatsApp number.
      expect(r.phones.map((p) => p.e164)).toContain("+12125550123");
      expect(r.whatsapp.map((w) => w.e164)).not.toContain("+12125550123");
    } finally {
      server.close();
    }
  });
});

describe("Baileys connection handling", () => {
  const ctx = { attempts: 0, everOpened: true, registered: true };
  it("stops on logout and conflicts, reconnects on transient errors", () => {
    expect(decideOnClose(DISCONNECT.loggedOut, ctx)).toEqual({ kind: "logged_out" });
    expect(decideOnClose(DISCONNECT.connectionReplaced, ctx).kind).toBe("stop");
    expect(decideOnClose(DISCONNECT.forbidden, ctx).kind).toBe("stop");
    expect(decideOnClose(DISCONNECT.multideviceMismatch, ctx).kind).toBe("stop");
    expect(decideOnClose(DISCONNECT.restartRequired, ctx)).toEqual({ kind: "reconnect", delayMs: 0 });
    expect(decideOnClose(DISCONNECT.connectionClosed, ctx)).toEqual({ kind: "reconnect", delayMs: 1000 });
    expect(decideOnClose(DISCONNECT.unavailableService, { ...ctx, attempts: 3 })).toEqual({ kind: "reconnect", delayMs: 8000 });
    expect(decideOnClose(DISCONNECT.connectionClosed, { ...ctx, attempts: 6 })).toEqual({ kind: "reconnect", delayMs: 30_000 });
    expect(decideOnClose(DISCONNECT.connectionClosed, { ...ctx, attempts: 8 }).kind).toBe("stop");
  });

  it("does not loop QR codes forever when nobody scans", () => {
    expect(decideOnClose(DISCONNECT.timedOut, { attempts: 0, everOpened: false, registered: false })).toEqual({ kind: "qr_expired" });
    expect(decideOnClose(DISCONNECT.timedOut, { attempts: 0, everOpened: true, registered: true }).kind).toBe("reconnect");
  });

  it("maps delivery receipts; only receipts mean delivered or read", () => {
    expect(mapBaileysStatus(1)).toBeNull();
    expect(mapBaileysStatus(2)).toBe("SENT");
    expect(mapBaileysStatus(3)).toBe("DELIVERED");
    expect(mapBaileysStatus(4)).toBe("READ");
    expect(mapBaileysStatus(0)).toBe("FAILED");
    expect(mapCloudStatus("delivered")).toBe("DELIVERED");
    expect(mapCloudStatus("accepted")).toBeNull();
  });
});

describe("Cloud API webhook signature", () => {
  it("accepts only an HMAC made with the app secret", () => {
    const body = Buffer.from('{"entry":[]}');
    const sig = "sha256=" + crypto.createHmac("sha256", "app-secret-1").update(body).digest("hex");
    expect(verifyWebhookSignature(body, sig, "app-secret-1")).toBe(true);
    expect(verifyWebhookSignature(body, sig, "other-secret")).toBe(false);
    expect(verifyWebhookSignature(Buffer.from('{"entry":[1]}'), sig, "app-secret-1")).toBe(false);
    expect(verifyWebhookSignature(body, undefined, "app-secret-1")).toBe(false);
    expect(verifyWebhookSignature(body, "sha256=abc", "app-secret-1")).toBe(false);
  });
});

describe("AI pitch safety", () => {
  it("requires a complete outreach profile", () => {
    expect(missingPitchFields({ ...profile, whatWeDo: null, valueProposition: " " })).toEqual(["What my company does", "Value proposition"]);
    expect(missingPitchFields(profile)).toEqual([]);
  });

  it("accepts an honest first-contact message", () => {
    const body = "Hi Acme Leather team, I'm Sara from Northwind Packaging. We make custom boxes with small minimums, which could suit leather goods shipping. Would a sample pack be useful? https://northwind-pack.test";
    expect(validatePitch("EMAIL", { subject: "Boxes for Acme Leather", body }, profile as any, lead)).toEqual([]);
  });

  it("rejects invented relationships, placeholders and unknown contact details", () => {
    const p = validatePitch(
      "EMAIL",
      { subject: "Following up on our call", body: "Hi [First Name], great talking to you last week. Email me at boss@gmail.com or see https://random-site.test" },
      profile as any,
      lead
    );
    expect(p.join(" ")).toMatch(/prior relationship/);
    expect(p.join(" ")).toMatch(/placeholder/);
    expect(p.join(" ")).toMatch(/boss@gmail.com/);
    expect(p.join(" ")).toMatch(/random-site.test/);
  });

  it("keeps WhatsApp messages short and the prompt grounded", () => {
    expect(validatePitch("WHATSAPP", { subject: null, body: "x".repeat(700) }, profile as any, lead)[0]).toMatch(/longer than/);
    const { system, user } = buildPitchPrompt("WHATSAPP", profile as any, { ...lead, description: "Handmade leather jackets" });
    expect(system).toMatch(/Never imply an earlier conversation/);
    expect(user).toContain("Handmade leather jackets");
    expect(user).toContain("Small minimum orders");
  });
});
