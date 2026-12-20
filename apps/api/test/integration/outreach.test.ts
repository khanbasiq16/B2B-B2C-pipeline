import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "../../src/db/client";
import {
  businessLeads,
  campaigns,
  contactConsentRecords,
  leads,
  messageDeliveryEvents,
  outreachMessages,
  outreachProfiles,
  whatsappAccounts,
  whatsappAuthState,
} from "../../src/db/schema";
import { redis } from "../../src/lib/redis";
import { aiService } from "../../src/ai/service";
import { loadBaileys, setBaileysModuleForTests } from "../../src/modules/whatsapp/baileysLoader";
import { useDbAuthState } from "../../src/modules/whatsapp/authStore";
import { BaileysManager } from "../../src/modules/whatsapp/baileysManager";
import { lockKey, qrKey } from "../../src/modules/whatsapp/accounts";
import { processWhatsAppSend } from "../../src/modules/whatsapp/sender";
import { applyDeliveryStatus, handleInboundMessage } from "../../src/modules/whatsapp/statusUpdates";
import { consentState, recordConsent } from "../../src/modules/whatsapp/consent";
import { PermanentSendError, type WhatsAppProvider } from "../../src/modules/whatsapp/types";
import { whatsappSendQueue } from "../../src/modules/whatsapp/sendQueue";
import { dailyKey, resumeSending } from "../../src/modules/whatsapp/guardrails";
import { env } from "../../src/lib/env";
import { reviewEmails } from "../../src/modules/outreach/service";
import { enqueueCurrentStage, maybeAdvanceCampaign } from "../../src/queues/orchestrator";
import { generateEmailQueue, outreachGenerateQueue } from "../../src/queues/queues";
import { cleanup, createCampaign, DB_TESTS, startApp } from "./helpers";

// Fictional 555-01xx numbers: nothing in this file ever reaches WhatsApp.
const N = (i: number) => `+1415555${String(100 + i).padStart(4, "0")}`;

async function waitFor(cond: () => Promise<boolean> | boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await cond()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("condition not met in time");
}

const accountIds: string[] = [];
const campaignIds: string[] = [];
const businessLeadIds: string[] = [];
const profileIds: string[] = [];

async function newAccount(provider: "BAILEYS" | "CLOUD_API" = "BAILEYS") {
  const [a] = await db.insert(whatsappAccounts).values({ label: `itest ${provider}`, provider }).returning();
  accountIds.push(a.id);
  return a;
}

describe.runIf(DB_TESTS)("WhatsApp + AI outreach (real Postgres + Redis, mocked WhatsApp and AI)", () => {
  let app: Awaited<ReturnType<typeof startApp>>;
  const ADMIN = process.env.ADMIN_API_TOKEN!;
  const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    fetch(app.base + path, {
      method,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${ADMIN}`, ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  beforeAll(async () => {
    app = await startApp();
    await db.delete(contactConsentRecords).where(inArray(contactConsentRecords.address, Array.from({ length: 20 }, (_, i) => N(i))));
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    setBaileysModuleForTests(null);
    await cleanup(campaignIds);
    if (businessLeadIds.length) await db.delete(businessLeads).where(inArray(businessLeads.id, businessLeadIds));
    if (accountIds.length) await db.delete(whatsappAccounts).where(inArray(whatsappAccounts.id, accountIds));
    if (profileIds.length) await db.delete(outreachProfiles).where(inArray(outreachProfiles.id, profileIds));
    await db.delete(contactConsentRecords).where(inArray(contactConsentRecords.address, Array.from({ length: 20 }, (_, i) => N(i))));
    await app.close();
  });

  it("stores the Baileys session encrypted in Postgres and reads it back", async () => {
    const acc = await newAccount();
    const s1 = await useDbAuthState(acc.id);
    s1.state.creds.me = { id: "14155550100:3@s.whatsapp.net", name: "Test" } as any;
    await s1.saveCreds();
    await s1.state.keys.set({
      "pre-key": { "1": { public: Buffer.from([1, 2, 3]), private: Buffer.from([4, 5, 6]) } },
      "message-secret": { abc: Buffer.from("secret-bytes") } as any,
    });

    const rows = await db.select().from(whatsappAuthState).where(eq(whatsappAuthState.accountId, acc.id));
    expect(rows.map((r) => r.type).sort()).toEqual(["creds", "message-secret", "pre-key"]);
    for (const r of rows) {
      // AES-GCM "iv:tag:ciphertext", never readable JSON or key material.
      expect(r.valueEnc.split(":")).toHaveLength(3);
      expect(r.valueEnc).not.toContain("14155550100");
      expect(r.valueEnc).not.toContain("noiseKey");
      expect(() => JSON.parse(r.valueEnc)).toThrow();
    }

    const s2 = await useDbAuthState(acc.id);
    expect(s2.state.creds.me?.id).toBe("14155550100:3@s.whatsapp.net");
    expect(Buffer.from(s2.state.creds.noiseKey.private).equals(Buffer.from(s1.state.creds.noiseKey.private))).toBe(true);
    const got = await s2.state.keys.get("pre-key", ["1", "2"]);
    expect(Object.keys(got)).toEqual(["1"]);
    expect(Buffer.from(got["1"].public).equals(Buffer.from([1, 2, 3]))).toBe(true);

    await s2.state.keys.set({ "pre-key": { "1": null } });
    expect(await s2.state.keys.get("pre-key", ["1"])).toEqual({});
    await s2.clear();
    expect(await db.select().from(whatsappAuthState).where(eq(whatsappAuthState.accountId, acc.id))).toHaveLength(0);
  });

  it("runs one locked socket per account: QR → connected → send → logged out (mocked socket)", async () => {
    const real = await loadBaileys();
    const onWhatsAppNumbers = new Set<string>();
    const sockets: any[] = [];
    class FakeSocket {
      ev = new EventEmitter();
      user: { id: string } | undefined;
      sent: { jid: string; content: unknown }[] = [];
      ended = false;
      async onWhatsApp(jid: string) {
        return onWhatsAppNumbers.has(jid) ? [{ jid, exists: true }] : [];
      }
      async sendMessage(jid: string, content: unknown) {
        this.sent.push({ jid, content });
        return { key: { id: `FAKE-${this.sent.length}` } };
      }
      end() {
        this.ended = true;
      }
      async logout() {}
    }
    setBaileysModuleForTests({
      ...real,
      makeWASocket: () => {
        const s = new FakeSocket();
        sockets.push(s);
        return s;
      },
      makeCacheableSignalKeyStore: (k: unknown) => k,
      Browsers: { ubuntu: () => ["Ubuntu", "Chrome", "1"] },
    });

    const acc = await newAccount();
    const opened: string[] = [];
    const m1 = new BaileysManager({ onOpen: (id) => void opened.push(id) });
    const m2 = new BaileysManager();
    try {
      expect(await m1.connect(acc.id)).toBe(true);
      // A second worker can't open the same number (WhatsApp would close both with 440).
      expect(await m2.connect(acc.id)).toBe(false);
      const sock = sockets[0];

      sock.ev.emit("connection.update", { qr: "2@fake-qr-reference" });
      await waitFor(async () => Boolean(await redis.get(qrKey(acc.id))));
      expect(await redis.get(qrKey(acc.id))).toMatch(/^data:image\/png;base64,/);
      expect((await db.select().from(whatsappAccounts).where(eq(whatsappAccounts.id, acc.id)))[0].status).toBe("QR_READY");

      sock.user = { id: "14155550199:7@s.whatsapp.net" };
      sock.ev.emit("connection.update", { connection: "open" });
      await waitFor(async () => (await db.select().from(whatsappAccounts).where(eq(whatsappAccounts.id, acc.id)))[0].status === "CONNECTED");
      const [row] = await db.select().from(whatsappAccounts).where(eq(whatsappAccounts.id, acc.id));
      expect(row.phoneNumber).toBe("+14155550199");
      expect(row.lastConnectedAt).not.toBeNull();
      expect(opened).toEqual([acc.id]);
      expect(await redis.get(qrKey(acc.id))).toBeNull();

      // A phone number is not assumed to be on WhatsApp.
      await expect(m1.sendText(acc.id, N(1), "hello")).rejects.toBeInstanceOf(PermanentSendError);
      onWhatsAppNumbers.add("14155550101@s.whatsapp.net");
      const r = await m1.sendText(acc.id, N(1), "hello");
      expect(r.providerMessageId).toBe("FAKE-1");
      expect(sock.sent).toEqual([{ jid: "14155550101@s.whatsapp.net", content: { text: "hello" } }]);

      // Logged out from the phone: keys deleted, no reconnect, lock released.
      sock.ev.emit("connection.update", { connection: "close", lastDisconnect: { error: { output: { statusCode: 401 } } } });
      await waitFor(async () => (await db.select().from(whatsappAccounts).where(eq(whatsappAccounts.id, acc.id)))[0].status === "LOGGED_OUT");
      expect(m1.isLocal(acc.id)).toBe(false);
      expect(await redis.get(lockKey(acc.id))).toBeNull();
      expect(await db.select().from(whatsappAuthState).where(eq(whatsappAuthState.accountId, acc.id))).toHaveLength(0);
      expect(sockets).toHaveLength(1);
    } finally {
      await m1.shutdown();
      await m2.shutdown();
      setBaileysModuleForTests(null);
    }
  });

  describe("sending rules", () => {
    let account: typeof whatsappAccounts.$inferSelect;
    let campaignId: string;
    let leadId: string;
    const provider = { kind: "BAILEYS" as const, calls: [] as string[], sendText: vi.fn() };

    async function message(recipient: string, status = "QUEUED", extra: Partial<typeof outreachMessages.$inferInsert> = {}) {
      const [lead] = await db.insert(leads).values({ campaignId, companyName: `Biz ${recipient}`, whatsapp: recipient }).returning();
      const [m] = await db
        .insert(outreachMessages)
        .values({ campaignId, leadId: lead.id, channel: "WHATSAPP", recipient, body: "Hi, Sara from Northwind here. Reply STOP to opt out.", status, whatsappAccountId: account.id, ...extra })
        .returning();
      return m;
    }
    const msg = async (id: string) => (await db.select().from(outreachMessages).where(eq(outreachMessages.id, id)))[0];

    beforeAll(async () => {
      // Local-hours window off for these tests (it depends on the clock); it has its own unit test.
      env.WHATSAPP_SEND_WINDOW = "";
      account = await newAccount();
      const c = await createCampaign({ channel: "WHATSAPP", status: "SENDING", testMode: true, whatsappAccountId: account.id });
      campaignIds.push(c.id);
      campaignId = c.id;
      provider.sendText.mockImplementation(async (_a: string, to: string) => {
        provider.calls.push(to);
        return { providerMessageId: `wamid.${crypto.randomUUID()}` };
      });
    });

    it("never sends without recorded consent, and opt-in needs evidence", async () => {
      const m = await message(N(2));
      expect(await processWhatsAppSend(m.id, provider as unknown as WhatsAppProvider)).toBe("skipped");
      expect((await msg(m.id)).status).toBe("FAILED");
      expect((await msg(m.id)).error).toMatch(/consent/);
      expect(provider.calls).toHaveLength(0);
      await expect(recordConsent({ channel: "WHATSAPP", address: N(2), status: "OPTED_IN", source: "manual" })).rejects.toThrow(/evidence/);
    });

    it("TEST mode simulates; LIVE sends exactly once", async () => {
      await recordConsent({ channel: "WHATSAPP", address: N(3), status: "OPTED_IN", source: "web form", evidence: "Contact form 2026-12-01: ticked 'message me on WhatsApp'" });
      const t = await message(N(3));
      expect(await processWhatsAppSend(t.id, provider as unknown as WhatsAppProvider)).toBe("test_sent");
      expect((await msg(t.id)).status).toBe("TEST_SENT");
      expect(provider.calls).toHaveLength(0);

      await db.update(campaigns).set({ testMode: false }).where(eq(campaigns.id, campaignId));
      const live = await message(N(3));
      expect(await processWhatsAppSend(live.id, provider as unknown as WhatsAppProvider)).toBe("sent");
      expect(await processWhatsAppSend(live.id, provider as unknown as WhatsAppProvider)).toBe("skipped");
      expect(provider.calls).toEqual([N(3)]);
      const sent = await msg(live.id);
      // Accepted by WhatsApp is SENT, not delivered.
      expect(sent.status).toBe("SENT");
      expect(sent.deliveredAt).toBeNull();

      // Delivery receipts move it forward, never backwards.
      await applyDeliveryStatus(sent.providerMessageId!, "DELIVERED");
      await applyDeliveryStatus(sent.providerMessageId!, "SENT");
      expect((await msg(live.id)).status).toBe("DELIVERED");
      await applyDeliveryStatus(sent.providerMessageId!, "READ");
      expect((await msg(live.id)).status).toBe("READ");
      await db.update(campaigns).set({ testMode: true }).where(eq(campaigns.id, campaignId));
    });

    it("a message interrupted mid-send is failed, not sent twice", async () => {
      await recordConsent({ channel: "WHATSAPP", address: N(4), status: "OPTED_IN", source: "manual", evidence: "Asked by phone on 2026-12-02" });
      const m = await message(N(4), "SENDING");
      expect(await processWhatsAppSend(m.id, provider as unknown as WhatsAppProvider)).toBe("failed");
      expect((await msg(m.id)).error).toMatch(/not retried/);
    });

    it("a STOP reply opts the number out and cancels its queued messages", async () => {
      await recordConsent({ channel: "WHATSAPP", address: N(5), status: "OPTED_IN", source: "manual", evidence: "Trade show sign-up sheet" });
      const queued = await message(N(5));
      expect(await handleInboundMessage(N(5), "STOP", "test")).toBe("OPTED_OUT");
      expect(await consentState("WHATSAPP", N(5))).toBe("OPTED_OUT");
      expect((await msg(queued.id)).status).toBe("OPTED_OUT");
      expect(await processWhatsAppSend(queued.id, provider as unknown as WhatsAppProvider)).toBe("skipped");
      expect(provider.calls).not.toContain(N(5));
    });

    it("a paused campaign defers instead of sending", async () => {
      await db.update(campaigns).set({ status: "PAUSED" }).where(eq(campaigns.id, campaignId));
      const m = await message(N(3));
      expect(await processWhatsAppSend(m.id, provider as unknown as WhatsAppProvider)).toBe("deferred");
      expect((await msg(m.id)).status).toBe("QUEUED");
      await db.update(campaigns).set({ status: "SENDING" }).where(eq(campaigns.id, campaignId));
    });

    describe("guardrails", () => {
      const send = (id: string) => processWhatsAppSend(id, provider as unknown as WhatsAppProvider);
      beforeAll(async () => {
        await db.update(campaigns).set({ testMode: false }).where(eq(campaigns.id, campaignId));
        for (const i of [6, 7, 8, 9]) {
          await recordConsent({ channel: "WHATSAPP", address: N(i), status: "OPTED_IN", source: "manual", evidence: "Opted in at the counter (test)" });
        }
      });
      afterAll(async () => {
        await db.update(campaigns).set({ testMode: true }).where(eq(campaigns.id, campaignId));
        await resumeSending(account.id);
        await redis.del(dailyKey(account.id));
      });

      it("never messages the same number again until it replies", async () => {
        const first = await message(N(6));
        expect(await send(first.id)).toBe("sent");
        const again = await message(N(6));
        expect(await send(again.id)).toBe("skipped");
        expect((await msg(again.id)).error).toMatch(/already got a message .* has not replied/);
        expect(provider.calls.filter((c) => c === N(6))).toHaveLength(1);

        await handleInboundMessage(N(6), "Yes, tell me more", "test");
        const afterReply = await message(N(6));
        expect(await send(afterReply.id)).toBe("sent");
      });

      it("adds the STOP line when a message has none, and blocks link shorteners", async () => {
        const plain = await message(N(7), "QUEUED", { body: "Hi, quick question about your roofing jobs." });
        provider.sendText.mockClear();
        expect(await send(plain.id)).toBe("sent");
        expect(provider.sendText.mock.calls[0][2]).toMatch(/Reply STOP/);

        const shortLink = await message(N(8), "QUEUED", { body: "Hi! See https://bit.ly/abc123 Reply STOP to opt out." });
        expect(await send(shortLink.id)).toBe("skipped");
        expect((await msg(shortLink.id)).error).toMatch(/link shortener/);
      });

      it("a new number gets a small warm-up daily cap", async () => {
        await redis.set(dailyKey(account.id), "10");
        const m = await message(N(9));
        expect(await send(m.id)).toBe("deferred");
        expect((await msg(m.id)).status).toBe("QUEUED");
        await redis.del(dailyKey(account.id));
      });

      it("pauses the account after repeated failures, and only an admin resume clears it", async () => {
        provider.sendText.mockImplementationOnce(async () => { throw new Error("boom 1"); })
          .mockImplementationOnce(async () => { throw new Error("boom 2"); })
          .mockImplementationOnce(async () => { throw new Error("boom 3"); });
        for (let i = 0; i < 3; i++) {
          const m = await message(N(20 + i));
          await recordConsent({ channel: "WHATSAPP", address: N(20 + i), status: "OPTED_IN", source: "manual", evidence: "test" });
          await send(m.id).catch(() => undefined);
        }
        const [acc] = await db.select().from(whatsappAccounts).where(eq(whatsappAccounts.id, account.id));
        expect(acc.sendingPausedAt).not.toBeNull();
        expect(acc.sendingPausedReason).toMatch(/3 messages in a row failed/);

        await recordConsent({ channel: "WHATSAPP", address: N(30), status: "OPTED_IN", source: "manual", evidence: "test" });
        const held = await message(N(30));
        provider.sendText.mockClear();
        expect(await send(held.id)).toBe("deferred");
        expect(provider.sendText).not.toHaveBeenCalled();

        const res = await call("POST", `/api/whatsapp/accounts/${account.id}/resume-sending`);
        expect(res.status).toBe(200);
        expect((await res.json()).account.guardrails.pausedAt).toBeNull();
        expect(await send(held.id)).toBe("sent");
      });

      it("pauses the account when many recipients opt out", async () => {
        for (const i of [40, 41, 42]) {
          await recordConsent({ channel: "WHATSAPP", address: N(i), status: "OPTED_IN", source: "manual", evidence: "test" });
          const m = await message(N(i));
          expect(await send(m.id)).toBe("sent");
          await handleInboundMessage(N(i), "stop", "test");
        }
        const [acc] = await db.select().from(whatsappAccounts).where(eq(whatsappAccounts.id, account.id));
        expect(acc.sendingPausedReason).toMatch(/opted out in the last 24 h/);
      });
    });
  });

  it("campaign flow: add leads (no send) → AI draft → review → queue only consented numbers", async () => {
    const gen = vi.spyOn(aiService, "generateJson").mockResolvedValue({
      value: { subject: null, body: "Hi Acme Leather team, this is Sara from Northwind Packaging. We make custom boxes with small minimums for leather goods. Would a free sample be useful?" },
      meta: { text: "", provider: "MOCK", model: "mock-1", latencyMs: 1 } as any,
    });

    // Incomplete AI profile: generation is refused with the missing fields.
    const incomplete = await (await call("POST", "/api/outreach-profile/profiles", { label: "Incomplete", fullName: "Sara" })).json();
    profileIds.push(incomplete.profile.id);
    expect(incomplete.profile.missingForPitch).toContain("What my company does");

    const prof = await (
      await call("POST", "/api/outreach-profile/profiles", {
        label: "Boxes",
        fullName: "Sara Khan",
        companyName: "Northwind Packaging",
        whatWeDo: "Custom corrugated boxes",
        servicesOffered: "Shipping boxes, retail packaging",
        valueProposition: "Small minimum orders, 10-day delivery",
        targetIndustries: ["Leather goods"],
      })
    ).json();
    profileIds.push(prof.profile.id);
    expect(prof.profile.missingForPitch).toEqual([]);

    // Cloud API account: secrets never come back from the API.
    const created = await call("POST", "/api/whatsapp/accounts", {
      provider: "CLOUD_API",
      label: "itest cloud",
      cloud: { phoneNumberId: "PNID-itest-1", accessToken: "EAAG-secret-token-123", appSecret: "app-secret-xyz", verifyToken: "verify-token-xyz" },
    });
    expect(created.status).toBe(201);
    const acc = (await created.json()).account;
    accountIds.push(acc.id);
    const listed = await (await call("GET", "/api/whatsapp/accounts")).text();
    for (const secret of ["EAAG-secret-token-123", "app-secret-xyz", "verify-token-xyz", "cloudConfigEnc"]) expect(listed).not.toContain(secret);

    const c = await (
      await call("POST", "/api/campaigns", {
        name: "itest whatsapp",
        industry: "Leather",
        location: "USA",
        targetLeadCount: 5,
        discoveryMode: "lead_database",
        channel: "WHATSAPP",
        requireApproval: true,
        whatsappAccountId: acc.id,
        outreachProfileId: prof.profile.id,
      })
    ).json();
    campaignIds.push(c.campaign.id);
    expect(c.campaign.channel).toBe("WHATSAPP");

    const bl = await db
      .insert(businessLeads)
      .values([
        { identityKey: `itest-wa-${Date.now()}-1`, companyName: "Acme Leather", normalizedName: "acme leather", whatsapp: N(10), phone: N(10) },
        { identityKey: `itest-wa-${Date.now()}-2`, companyName: "Beta Leather", normalizedName: "beta leather", whatsapp: N(11) },
        { identityKey: `itest-wa-${Date.now()}-3`, companyName: "Phone Only Co", normalizedName: "phone only co", phone: N(12) },
      ])
      .returning();
    businessLeadIds.push(...bl.map((b) => b.id));
    const add = await (await call("POST", "/api/lead-database/leads/add-to-campaign", { campaignId: c.campaign.id, ids: bl.map((b) => b.id) })).json();
    expect(add.added).toBe(2);
    expect(add.skipped).toEqual([{ businessLeadId: bl[2].id, reason: "no published WhatsApp number" }]);
    // Adding leads never creates or sends a message.
    expect(await db.select().from(outreachMessages).where(eq(outreachMessages.campaignId, c.campaign.id))).toHaveLength(0);

    const campaignLeads = await db.select().from(leads).where(eq(leads.campaignId, c.campaign.id));
    const acme = campaignLeads.find((l) => l.companyName === "Acme Leather")!;
    const beta = campaignLeads.find((l) => l.companyName === "Beta Leather")!;
    expect(acme.whatsapp).toBe(N(10));

    const elig = await (await call("GET", `/api/campaigns/${c.campaign.id}/outreach/whatsapp/eligibility`)).json();
    expect(elig.leads.every((l: { eligible: boolean }) => !l.eligible)).toBe(true);

    for (const l of [acme, beta]) {
      const r = await call("POST", `/api/campaigns/${c.campaign.id}/outreach/regenerate`, { channel: "WHATSAPP", leadId: l.id });
      expect(r.status).toBe(200);
      const { message } = await r.json();
      expect(message.status).toBe("GENERATED");
      expect(message.body).toMatch(/STOP/);
    }
    expect(gen).toHaveBeenCalledTimes(2);

    // Queueing needs explicit confirmation and an active campaign.
    expect((await call("POST", `/api/campaigns/${c.campaign.id}/outreach/whatsapp/send`, {})).status).toBe(400);
    expect((await call("POST", `/api/campaigns/${c.campaign.id}/outreach/whatsapp/send`, { confirm: true })).status).toBe(409);
    await db.update(campaigns).set({ status: "SENDING" }).where(eq(campaigns.id, c.campaign.id));
    const none = await (await call("POST", `/api/campaigns/${c.campaign.id}/outreach/whatsapp/send`, { confirm: true })).json();
    expect(none.queued).toBe(0); // nothing approved yet

    // Consent for Beta only, recorded with evidence through the API.
    expect((await call("POST", "/api/whatsapp/consent", { phone: N(11), status: "OPTED_IN", source: "manual" })).status).toBe(400);
    expect((await call("POST", "/api/whatsapp/consent", { phone: N(11), status: "OPTED_IN", source: "inbound enquiry", evidence: "Customer messaged us first on 2026-12-03" })).status).toBe(201);

    const review = await (await call("POST", `/api/campaigns/${c.campaign.id}/outreach/review`, { action: "approve", allPending: true })).json();
    expect(review.whatsapp.updated).toBe(2);
    const sent = await (await call("POST", `/api/campaigns/${c.campaign.id}/outreach/whatsapp/send`, { confirm: true })).json();
    expect(sent.queued).toBe(1);
    expect(sent.blocked).toHaveLength(1);
    expect(sent.testMode).toBe(true);

    const msgs = await db.select().from(outreachMessages).where(eq(outreachMessages.campaignId, c.campaign.id));
    const betaMsg = msgs.find((m) => m.leadId === beta.id)!;
    const acmeMsg = msgs.find((m) => m.leadId === acme.id)!;
    expect(betaMsg.status).toBe("QUEUED");
    expect(acmeMsg.status).toBe("FAILED");
    expect(acmeMsg.error).toMatch(/consent/);
    const job = await whatsappSendQueue(acc.id).getJob(`wa-${betaMsg.id}`);
    expect(job?.data).toEqual({ messageId: betaMsg.id });
    await job?.remove();

    const stats = await (await call("GET", `/api/campaigns/${c.campaign.id}/outreach/stats`)).json();
    expect(stats.stats.whatsapp).toMatchObject({ queued: 1, failed: 1, delivered: 0 });

    // Cloud API webhook: unsigned → 401; signed → delivery applied.
    await db.update(outreachMessages).set({ status: "SENT", providerMessageId: "wamid.itest-1" }).where(eq(outreachMessages.id, betaMsg.id));
    const payload = JSON.stringify({
      entry: [{ changes: [{ value: { metadata: { phone_number_id: "PNID-itest-1" }, statuses: [{ id: "wamid.itest-1", status: "delivered" }] } }] }],
    });
    const unsigned = await fetch(`${app.base}/webhooks/whatsapp`, { method: "POST", headers: { "Content-Type": "application/json" }, body: payload });
    expect(unsigned.status).toBe(401);
    const sig = "sha256=" + crypto.createHmac("sha256", "app-secret-xyz").update(payload).digest("hex");
    const signed = await fetch(`${app.base}/webhooks/whatsapp`, { method: "POST", headers: { "Content-Type": "application/json", "X-Hub-Signature-256": sig }, body: payload });
    expect(signed.status).toBe(200);
    expect((await db.select().from(outreachMessages).where(eq(outreachMessages.id, betaMsg.id)))[0].status).toBe("DELIVERED");
    const verify = await fetch(`${app.base}/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=verify-token-xyz&hub.challenge=42`);
    expect(await verify.text()).toBe("42");
    expect((await fetch(`${app.base}/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=42`)).status).toBe(403);

    // Admin-only endpoints.
    expect((await fetch(`${app.base}/api/whatsapp/accounts/${acc.id}/qr`)).status).toBe(401);
    expect(await db.select().from(messageDeliveryEvents).where(eq(messageDeliveryEvents.messageId, betaMsg.id))).not.toHaveLength(0);
    gen.mockRestore();
  });

  it("WhatsApp-only pipeline: drafts are queued for generation, never emails, and the campaign waits for review", async () => {
    const c = await createCampaign({ channel: "WHATSAPP", status: "GENERATING_EMAILS", discoveryMode: "lead_database" });
    campaignIds.push(c.id);
    const [l] = await db.insert(leads).values({ campaignId: c.id, companyName: "Gamma Leather", whatsapp: N(13), qualificationStatus: "QUALIFIED" }).returning();
    await enqueueCurrentStage(c.id);
    const job = await outreachGenerateQueue.getJob(`wa-draft-${l.id}-legacy`);
    expect(job?.data).toMatchObject({ campaignId: c.id, leadId: l.id, channel: "WHATSAPP" });
    expect(await generateEmailQueue.getJob(`generate-${l.id}-legacy`)).toBeUndefined();
    await job?.remove();

    await db.insert(outreachMessages).values({ campaignId: c.id, leadId: l.id, channel: "WHATSAPP", recipient: N(13), body: "draft", status: "GENERATED" });
    await maybeAdvanceCampaign(c.id);
    expect((await db.select().from(campaigns).where(eq(campaigns.id, c.id)))[0].status).toBe("SENDING");
    await maybeAdvanceCampaign(c.id);
    // A draft awaiting review keeps the campaign open.
    expect((await db.select().from(campaigns).where(eq(campaigns.id, c.id)))[0].status).toBe("SENDING");
    await db.update(outreachMessages).set({ status: "REJECTED" }).where(eq(outreachMessages.leadId, l.id));
    await maybeAdvanceCampaign(c.id);
    expect((await db.select().from(campaigns).where(eq(campaigns.id, c.id)))[0].status).toMatch(/^COMPLETED/);
  });

  it("Email + WhatsApp campaign: email-only lead → email, WhatsApp-only lead → WhatsApp, both → both", async () => {
    const c = await createCampaign({ channel: "MULTI_CHANNEL", status: "GENERATING_EMAILS", discoveryMode: "lead_database" });
    campaignIds.push(c.id);
    const [emailOnly] = await db.insert(leads).values({ campaignId: c.id, companyName: "Email Only Co", email: "hello@email-only.example", qualificationStatus: "QUALIFIED" }).returning();
    const [waOnly] = await db.insert(leads).values({ campaignId: c.id, companyName: "WA Only Co", whatsapp: N(14), qualificationStatus: "QUALIFIED" }).returning();
    const [both] = await db.insert(leads).values({ campaignId: c.id, companyName: "Both Co", email: "hi@both.example", whatsapp: N(15), qualificationStatus: "QUALIFIED" }).returning();
    await enqueueCurrentStage(c.id);
    const emailJob = (id: string) => generateEmailQueue.getJob(`generate-${id}-legacy`);
    const waJob = (id: string) => outreachGenerateQueue.getJob(`wa-draft-${id}-legacy`);
    expect(await emailJob(emailOnly.id)).toBeDefined();
    expect(await waJob(emailOnly.id)).toBeUndefined();
    expect(await emailJob(waOnly.id)).toBeUndefined();
    expect(await waJob(waOnly.id)).toBeDefined();
    expect(await emailJob(both.id)).toBeDefined();
    expect(await waJob(both.id)).toBeDefined();
    for (const l of [emailOnly, waOnly, both]) {
      await (await emailJob(l.id))?.remove();
      await (await waJob(l.id))?.remove();
    }
  });

  it("email approval gate: unapproved emails are never queued; rejecting the last one completes the campaign", async () => {
    const c = await createCampaign({ channel: "EMAIL", status: "SENDING", requireApproval: true, discoveryMode: "lead_database" });
    campaignIds.push(c.id);
    const [l] = await db
      .insert(leads)
      .values({ campaignId: c.id, companyName: "Delta Co", email: "info@delta.test", qualificationStatus: "QUALIFIED", emailStatus: "READY", emailReview: "PENDING", emailSubject: "Hi", emailBody: "Body" })
      .returning();
    await enqueueCurrentStage(c.id);
    expect((await db.select().from(leads).where(eq(leads.id, l.id)))[0].emailStatus).toBe("READY");
    expect((await db.select().from(campaigns).where(eq(campaigns.id, c.id)))[0].status).toBe("SENDING");
    const r = await reviewEmails(c.id, [l.id], "reject", "itest", "not a fit");
    expect(r.updated).toBe(1);
    expect((await db.select().from(campaigns).where(and(eq(campaigns.id, c.id))))[0].status).toMatch(/^COMPLETED/);
  });
});
