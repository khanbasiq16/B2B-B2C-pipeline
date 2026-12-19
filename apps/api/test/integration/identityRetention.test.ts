import { afterAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { db } from "../../src/db/client";
import { advertisingEvidence, leadIdentityMatches, leads, websiteCrawls } from "../../src/db/schema";
import { resolveLeadIdentity } from "../../src/modules/discovery/identity/resolver";
import { ingestSearchCapture } from "../../src/modules/discovery/search/captureIngest";
import { runRetention } from "../../src/modules/retention/retention";
import { websiteCrawlQueue } from "../../src/queues/queues";
import { cleanup, createCampaign, DB_TESTS } from "./helpers";

const DAY = 24 * 60 * 60 * 1000;

describe.runIf(DB_TESTS)("entity resolution (real Postgres)", () => {
  const campaignIds: string[] = [];
  afterAll(async () => {
    await cleanup(campaignIds);
    await websiteCrawlQueue.obliterate({ force: true });
  });

  async function lead(campaignId: string, values: Partial<typeof leads.$inferInsert>, ageMs = 0) {
    const [row] = await db
      .insert(leads)
      .values({ campaignId, companyName: values.companyName ?? "Co", createdAt: new Date(Date.now() - ageMs), ...values })
      .returning();
    return row;
  }

  it("merges a strong match (same business social + phone) into the older lead, keeping sources", async () => {
    const c = await createCampaign();
    campaignIds.push(c.id);
    const older = await lead(c.id, { domain: "acme.com", facebook: "https://facebook.com/acme", phone: "+12145550123", leadSources: [{ scraperConfigId: null, scraperName: "A", provider: "x", actorId: "x", runId: "r1", discoveredAt: "" }] }, 60_000);
    const newer = await lead(c.id, { domain: "acme-roofing.net", facebook: "https://www.facebook.com/acme/", phone: "+12145550123", email: "info@acme-roofing.net", leadSources: [{ scraperConfigId: null, scraperName: "B", provider: "x", actorId: "x", runId: "r2", discoveredAt: "" }] });

    // Both crawls finish at the same time: exactly one decision is recorded.
    await Promise.all([resolveLeadIdentity(older.id), resolveLeadIdentity(newer.id)]);

    const matches = await db.select().from(leadIdentityMatches).where(eq(leadIdentityMatches.campaignId, c.id));
    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatchObject({ leadId: newer.id, matchedLeadId: older.id, decision: "MERGED" });
    const [n] = await db.select().from(leads).where(eq(leads.id, newer.id));
    const [o] = await db.select().from(leads).where(eq(leads.id, older.id));
    expect(n.duplicateOfLeadId).toBe(older.id);
    expect(n.qualificationStatus).toBe("DISQUALIFIED");
    expect(o.email).toBe("info@acme-roofing.net"); // blank filled from the duplicate
    expect(o.leadSources!.map((s) => s.scraperName).sort()).toEqual(["A", "B"]);
  });

  it("only flags an uncertain match (same phone, different domains) and keeps both", async () => {
    const c = await createCampaign();
    campaignIds.push(c.id);
    const a = await lead(c.id, { companyName: "First Roofing", domain: "one.com", phone: "+12145550199" }, 1000);
    const b = await lead(c.id, { companyName: "Other Plumbing", domain: "two.com", phone: "+12145550199" });
    await resolveLeadIdentity(b.id);
    const [m] = await db.select().from(leadIdentityMatches).where(eq(leadIdentityMatches.campaignId, c.id));
    expect(m).toMatchObject({ decision: "FLAGGED", leadId: b.id, matchedLeadId: a.id, score: 30 });
    const both = await db.select().from(leads).where(eq(leads.campaignId, c.id));
    expect(both.every((l) => l.duplicateOfLeadId === null)).toBe(true);
  });

  it("does not match two businesses that only share a free-mail address", async () => {
    const c = await createCampaign();
    campaignIds.push(c.id);
    await lead(c.id, { domain: "x1.com", email: "owner@gmail.com" }, 1000);
    const b = await lead(c.id, { domain: "x2.com", email: "owner@gmail.com" });
    expect(await resolveLeadIdentity(b.id)).toEqual([]);
  });

  it("concurrent captures of the same domain create one lead", async () => {
    const c = await createCampaign({ discoveryMode: "search_capture" });
    campaignIds.push(c.id);
    const page = (n: number) => `<body><div id="rso"><div><a href="https://same-domain-co.com/p${n}"><h3>Same Co ${n}</h3></a></div></div></body>`;
    const results = await Promise.all(
      [1, 2, 3, 4].map((n) => ingestSearchCapture({ campaignId: c.id, pageUrl: `https://www.google.com/search?q=same${n}`, html: page(n) }))
    );
    const rows = await db.select().from(leads).where(and(eq(leads.campaignId, c.id), eq(leads.domain, "same-domain-co.com")));
    expect(rows).toHaveLength(1);
    expect(results.reduce((s, r) => s + r.leadsCreated, 0)).toBe(1);
    expect(results.reduce((s, r) => s + r.leadsMerged, 0)).toBe(3);
    expect(rows[0].leadSources).toHaveLength(4);
  });
});

describe.runIf(DB_TESTS)("retention (real Postgres)", () => {
  const campaignIds: string[] = [];
  afterAll(() => cleanup(campaignIds));
  const settings = { evidenceHtmlDays: 90, crawlPagesDays: 90, crawlHistoryDays: 180 };

  it("dry-runs, purges only expired data of finished campaigns, protects active ones, and is idempotent", async () => {
    const done = await createCampaign({ status: "COMPLETED" });
    const active = await createCampaign({ status: "ENRICHING" });
    campaignIds.push(done.id, active.id);
    const now = new Date();
    const old = new Date(now.getTime() - 200 * DAY);
    const recent = new Date(now.getTime() - 5 * DAY);

    const [doneLead] = await db.insert(leads).values({ campaignId: done.id, companyName: "Done Co", domain: "done.com" }).returning();
    const [activeLead] = await db.insert(leads).values({ campaignId: active.id, companyName: "Active Co", domain: "active.com" }).returning();

    const ev = (campaignId: string, observedAt: Date) => ({
      campaignId,
      category: "GOOGLE_SEARCH_SPONSORED",
      platform: "google_search",
      status: "VERIFIED",
      verificationMethod: "test",
      evidenceHtml: "<div>ad</div>",
      observedAt,
    });
    const [oldEv] = await db.insert(advertisingEvidence).values(ev(done.id, old)).returning();
    const [newEv] = await db.insert(advertisingEvidence).values(ev(done.id, recent)).returning();
    const [activeEv] = await db.insert(advertisingEvidence).values(ev(active.id, old)).returning();

    const crawl = (leadId: string, campaignId: string, startedAt: Date) => ({
      leadId,
      campaignId,
      domain: "x",
      startUrl: "https://x",
      status: "COMPLETED",
      pages: [{ url: "https://x", status: 200, kind: "home", rendered: false }],
      extracted: { emails: [] },
      startedAt,
    });
    const [oldCrawl] = await db.insert(websiteCrawls).values(crawl(doneLead.id, done.id, old)).returning();
    const [latestCrawl] = await db.insert(websiteCrawls).values(crawl(doneLead.id, done.id, recent)).returning();
    const [activeCrawl] = await db.insert(websiteCrawls).values(crawl(activeLead.id, active.id, old)).returning();

    const scope = { settings, now, campaignIds: [done.id, active.id] };
    const dry = await runRetention({ dryRun: true, trigger: "test", ...scope });
    expect(dry).toMatchObject({ evidenceHtmlPurged: 1, crawlPagesPurged: 1, crawlRowsDeleted: 1, protectedCampaigns: 1 });
    // Dry run changed nothing.
    const [stillThere] = await db.select().from(advertisingEvidence).where(eq(advertisingEvidence.id, oldEv.id));
    expect(stillThere.evidenceHtml).toBe("<div>ad</div>");

    const real = await runRetention({ dryRun: false, trigger: "test", ...scope });
    expect(real).toMatchObject({ evidenceHtmlPurged: 1, crawlRowsDeleted: 1 });

    const [purged] = await db.select().from(advertisingEvidence).where(eq(advertisingEvidence.id, oldEv.id));
    expect(purged.evidenceHtml).toBeNull();
    expect(purged.evidencePurgedAt).not.toBeNull();
    expect(purged.adHeadline === null && purged.status).toBe("VERIFIED"); // metadata kept
    expect((await db.select().from(advertisingEvidence).where(eq(advertisingEvidence.id, newEv.id)))[0].evidenceHtml).not.toBeNull();
    expect((await db.select().from(advertisingEvidence).where(eq(advertisingEvidence.id, activeEv.id)))[0].evidenceHtml).not.toBeNull();
    expect(await db.select().from(websiteCrawls).where(eq(websiteCrawls.id, oldCrawl.id))).toHaveLength(0);
    expect((await db.select().from(websiteCrawls).where(eq(websiteCrawls.id, latestCrawl.id)))[0].extracted).not.toBeNull();
    expect((await db.select().from(websiteCrawls).where(eq(websiteCrawls.id, activeCrawl.id)))[0].pages).not.toBeNull();

    const again = await runRetention({ dryRun: false, trigger: "test", ...scope });
    expect(again).toMatchObject({ evidenceHtmlPurged: 0, crawlPagesPurged: 0, crawlRowsDeleted: 0 });
  });
});
