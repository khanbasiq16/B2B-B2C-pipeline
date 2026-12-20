import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, inArray, or } from "drizzle-orm";
import { db } from "../../src/db/client";
import {
  businessContacts,
  businessLeadMatches,
  businessLeads,
  campaigns,
  discoveryJobSources,
  discoveryJobs,
  leads,
  suppressionEntries,
  websiteCrawls,
} from "../../src/db/schema";
import { env } from "../../src/lib/env";
import { createExtensionToken } from "../../src/lib/extensionTokens";
import { addLeadsToCampaign } from "../../src/modules/leadDatabase/campaignLink";
import { clearEmailDomainCache, type DnsResolver } from "../../src/modules/leadDatabase/emailValidation";
import { ingestBusiness } from "../../src/modules/leadDatabase/ingest";
import { listJobEvents } from "../../src/modules/leadDatabase/jobEvents";
import { cancelJob, createDiscoveryJob, deleteJob, getJob, pauseJob, recoverDiscoveryJobs, resumeJob, retryJob } from "../../src/modules/leadDatabase/jobs";
import { DeferJob, processCrawlJob, processSourceJob } from "../../src/modules/leadDatabase/processors";
import { syncSourceRegistry } from "../../src/modules/leadDatabase/sources/registry";
import { startCampaign } from "../../src/queues/orchestrator";
import { discoveryCrawlQueue, discoverySourceQueue, generateEmailQueue, qualifyQueue, sendEmailQueue } from "../../src/queues/queues";
import { cleanup, createCampaign, DB_TESTS, startApp } from "./helpers";
import { redis } from "../../src/lib/redis";
import { discoveryResults } from "../../src/db/schema";
import type { SourceContext } from "../../src/modules/leadDatabase/sources/types";

const TEST_DOMAINS = ["127.0.0.2", "127.0.0.3", "127.0.0.4", "127.0.0.5", "same-co.example"];

// Fake DNS for the fixture email domains (no real lookups in tests).
const resolver: DnsResolver = {
  async resolveMx(d) {
    if (d === "alphabuilders.example") return [{ exchange: "mx.alphabuilders.example", priority: 10 }];
    throw Object.assign(new Error("nx"), { code: "ENOTFOUND" });
  },
  async resolveAny(d) {
    return d === "alphabuilders.example";
  },
};

function site(name: string, extra = ""): http.Server {
  return http.createServer((req, res) => {
    const pages: Record<string, string> = {
      "/robots.txt": "User-agent: *\nAllow: /\n",
      "/": `<html><head><title>${name} | London builders</title>
        <script type="application/ld+json">{"@type":"HomeAndConstructionBusiness","name":"${name} Ltd","address":{"streetAddress":"1 High Street","addressLocality":"London"}}</script></head>
        <body><nav><a href="/contact">Contact</a></nav><p>${"Construction and renovation in London. ".repeat(20)}</p>
        <a href="https://www.facebook.com/alphabuilders">Facebook</a>${extra}</body></html>`,
      "/contact": `<html><body><a href="mailto:info@alphabuilders.example">Email</a> <a href="tel:+442079460958">020 7946 0958</a>
        <script>var x = "tracking@thirdparty.example";</script></body></html>`,
    };
    const body = pages[req.url ?? ""];
    if (body === undefined) return res.writeHead(404, { "content-type": "text/html" }).end("nf");
    res.writeHead(200, { "content-type": req.url === "/robots.txt" ? "text/plain" : "text/html" }).end(body);
  });
}

const listen = (s: http.Server, ip: string) =>
  new Promise<string>((r) => s.listen(0, ip, () => r(`http://${ip}:${(s.address() as AddressInfo).port}`)));

async function cleanLeads() {
  await db.delete(businessLeads).where(or(inArray(businessLeads.domain, TEST_DOMAINS), eq(businessLeads.normalizedName, "concurrent test")));
}

describe.runIf(DB_TESTS)("Lead Database: discovery jobs → leads → campaigns (real Postgres + Redis)", () => {
  const servers: http.Server[] = [];
  let siteA: string;
  let siteB: string;
  let failing: string;
  let tooMany: string;
  const campaignIds: string[] = [];
  const jobIds: string[] = [];
  const savedDelay = env.CRAWLER_DELAY_MS;

  beforeAll(async () => {
    (env as any).CRAWLER_DELAY_MS = 0;
    clearEmailDomainCache();
    await syncSourceRegistry();
    await cleanLeads();
    const a = site("Alpha Builders");
    const b = site("Alpha Builders");
    const f = http.createServer((req, res) => (req.url === "/robots.txt" ? res.writeHead(404).end() : res.writeHead(500).end("boom")));
    const slow = http.createServer((req, res) => (req.url === "/robots.txt" ? res.writeHead(404).end() : res.writeHead(429, { "content-type": "text/html" }).end("slow down")));
    servers.push(a, b, f, slow);
    tooMany = await listen(slow, "127.0.0.5");
    siteA = await listen(a, "127.0.0.2");
    siteB = await listen(b, "127.0.0.3");
    failing = await listen(f, "127.0.0.4");
  });

  afterAll(async () => {
    (env as any).CRAWLER_DELAY_MS = savedDelay;
    if (jobIds.length) await db.delete(discoveryJobs).where(inArray(discoveryJobs.id, jobIds));
    await cleanup(campaignIds);
    await cleanLeads();
    await db.delete(suppressionEntries).where(eq(suppressionEntries.reason, "itest"));
    for (const q of [discoverySourceQueue, discoveryCrawlQueue, qualifyQueue, generateEmailQueue, sendEmailQueue]) await q.obliterate({ force: true });
    await Promise.all(servers.map((s) => new Promise<void>((r) => s.close(() => r()))));
  });

  let leadA: typeof businessLeads.$inferSelect;
  let leadB: typeof businessLeads.$inferSelect;

  it("runs a job end to end: source → crawl → extraction → validation → dedupe → scoring", async () => {
    const job = await createDiscoveryJob(
      {
        industry: "Construction",
        sources: ["url_list"],
        seedUrls: [siteA, `${siteA}/about`, siteB],
        locations: [{ city: "London", country: "United Kingdom" }],
        targetLeadCount: 10,
        maxDepth: 1,
        maxPagesPerDomain: 4,
      },
      "itest"
    );
    jobIds.push(job.id);
    expect(job.status).toBe("QUEUED");
    expect(job.locations[0].countryCode).toBe("GB");

    await processSourceJob(job.id, "url_list");
    const found = await db.select().from(businessLeads).where(inArray(businessLeads.domain, ["127.0.0.2", "127.0.0.3"]));
    expect(found).toHaveLength(2); // two seeds on the same domain → one lead
    expect(found.every((l) => l.crawlStatus === "PENDING" && l.companyName === l.domain)).toBe(true);

    for (const l of found) await processCrawlJob(job.id, l.id, { resolver });

    [leadA] = await db.select().from(businessLeads).where(eq(businessLeads.domain, "127.0.0.2"));
    [leadB] = await db.select().from(businessLeads).where(eq(businessLeads.domain, "127.0.0.3"));
    expect(leadA).toMatchObject({
      companyName: "Alpha Builders Ltd",
      email: "info@alphabuilders.example",
      emailType: "INFO",
      emailStatus: "MX_VALID",
      emailRoleBased: true,
      phone: "+442079460958",
      phoneCountry: "GB",
      crawlStatus: "CRAWLED",
      countryCode: "GB",
      city: "London",
      address: "1 High Street",
    });
    expect(leadA.social.facebook).toBe("https://facebook.com/alphabuilders");
    expect(leadA.contactPageUrl).toBe(`${siteA}/contact`);
    expect(leadA.leadScore).toBeGreaterThanOrEqual(60);
    expect(leadA.lastVerifiedAt).not.toBeNull();

    const contacts = await db.select().from(businessContacts).where(eq(businessContacts.businessLeadId, leadA.id));
    expect(contacts.find((c) => c.type === "EMAIL")).toMatchObject({ value: "info@alphabuilders.example", sourcePage: `${siteA}/contact`, extractionMethod: "mailto", verificationStatus: "MX_VALID", contactType: "INFO" });
    expect(contacts.map((c) => c.value)).not.toContain("tracking@thirdparty.example");
    expect(await db.select().from(websiteCrawls).where(eq(websiteCrawls.businessLeadId, leadA.id))).toHaveLength(1);

    // Same business on a second domain (same Facebook page + phone + name/city) → HIGH → merged.
    expect(leadB.duplicateOfId).toBe(leadA.id);
    const [m] = await db.select().from(businessLeadMatches).where(eq(businessLeadMatches.businessLeadId, leadB.id));
    expect(m.decision).toBe("MERGED");

    const done = await getJob(job.id);
    expect(done!.status).toBe("COMPLETED");
    // Both seeds turned out to be one business: one unique lead, one duplicate.
    expect(done!.stats).toMatchObject({ discovered: 1, crawled: 1, emails: 1, duplicates: 1, validLeads: 1, failedUrls: 0 });

    // Live log: every step is recorded, in order.
    const events = await listJobEvents(job.id, 0, 500);
    const text = events.map((e) => `${e.level}|${e.type}|${e.message}`);
    expect(text[0]).toMatch(/^info\|job\|Job created/);
    expect(text.some((t) => /^info\|source\|.*started/.test(t))).toBe(true);
    expect(text.some((t) => /^info\|search\|url_list: ".*" → \d+ result/.test(t))).toBe(true);
    expect(text.some((t) => /^success\|lead\|New lead: .*127\.0\.0\.2/.test(t))).toBe(true);
    expect(text.some((t) => /^info\|crawl\|Crawling 127\.0\.0\.2/.test(t))).toBe(true);
    expect(text.some((t) => /^success\|crawl\|127\.0\.0\.2: done — 1 email\(s\), 1 phone\(s\), score \d+/.test(t))).toBe(true);
    expect(text.some((t) => /^success\|source\|url_list: finished/.test(t))).toBe(true);
    expect(text[text.length - 1]).toMatch(/^success\|job\|Job completed: 1 lead/);
    expect(events.map((e) => e.id)).toEqual([...events.map((e) => e.id)].sort((a, b) => a - b));
    // Cursor + tail
    expect(await listJobEvents(job.id, events[events.length - 1].id)).toHaveLength(0);
    expect((await listJobEvents(job.id, events[2].id)).map((e) => e.id)).toEqual(events.slice(3).map((e) => e.id));
    expect((await listJobEvents(job.id, null, 2)).map((e) => e.id)).toEqual(events.slice(-2).map((e) => e.id));
  });

  it("re-running a crawl is idempotent", async () => {
    const before = await db.select().from(websiteCrawls).where(eq(websiteCrawls.businessLeadId, leadA.id));
    await processCrawlJob(jobIds[0], leadA.id, { resolver });
    expect(await db.select().from(websiteCrawls).where(eq(websiteCrawls.businessLeadId, leadA.id))).toHaveLength(before.length);
  });

  it("adds selected leads to an existing campaign without sending, preventing duplicates and honouring suppression", async () => {
    const c = await createCampaign({ discoveryMode: "lead_database" });
    campaignIds.push(c.id);
    const r1 = await addLeadsToCampaign({ campaignId: c.id, businessLeadIds: [leadA.id, leadB.id], excludeDuplicates: true, actor: "itest" });
    expect(r1).toMatchObject({ added: 1, alreadyInCampaign: 0 });
    expect(r1.skipped).toEqual([{ businessLeadId: leadB.id, reason: "duplicate of another lead" }]);

    const r2 = await addLeadsToCampaign({ campaignId: c.id, businessLeadIds: [leadA.id], excludeDuplicates: true, actor: "itest" });
    expect(r2).toMatchObject({ added: 0, alreadyInCampaign: 1 });

    const [row] = await db.select().from(leads).where(and(eq(leads.campaignId, c.id), eq(leads.businessLeadId, leadA.id)));
    expect(row).toMatchObject({ email: "info@alphabuilders.example", source: "lead_database", scrapeStatus: "SCRAPED", qualificationStatus: "PENDING", emailStatus: "NOT_READY" });
    const [camp] = await db.select().from(campaigns).where(eq(campaigns.id, c.id));
    expect(camp).toMatchObject({ status: "DRAFT", testMode: true });
    expect((await sendEmailQueue.getJobs(["waiting", "delayed", "active"])).filter((j) => j.data.campaignId === c.id)).toHaveLength(0);

    // Suppressed address is skipped in another campaign.
    const c2 = await createCampaign({ discoveryMode: "lead_database" });
    campaignIds.push(c2.id);
    await db.insert(suppressionEntries).values({ email: "info@alphabuilders.example", reason: "itest" });
    const r3 = await addLeadsToCampaign({ campaignId: c2.id, businessLeadIds: [leadA.id], excludeDuplicates: true, actor: "itest" });
    expect(r3.skipped[0].reason).toMatch(/suppressed/);
    await db.delete(suppressionEntries).where(eq(suppressionEntries.reason, "itest"));

    // Do-not-contact leads are never added.
    await db.update(businessLeads).set({ status: "DO_NOT_CONTACT" }).where(eq(businessLeads.id, leadA.id));
    const r4 = await addLeadsToCampaign({ campaignId: c2.id, businessLeadIds: [leadA.id], excludeDuplicates: true, actor: "itest" });
    expect(r4.skipped[0].reason).toMatch(/DO_NOT_CONTACT/);
    await db.update(businessLeads).set({ status: "NEW" }).where(eq(businessLeads.id, leadA.id));

    // Start: the existing pipeline takes over at qualification (no scrape stage).
    await startCampaign(c.id);
    const [started] = await db.select().from(campaigns).where(eq(campaigns.id, c.id));
    expect(started.status).toBe("QUALIFYING");
    expect(started.testMode).toBe(true);

    // A running/completed campaign does not take new leads.
    await expect(addLeadsToCampaign({ campaignId: c.id, businessLeadIds: [leadA.id], excludeDuplicates: true, actor: "itest" })).rejects.toMatchObject({ status: 409 });
  });

  it("pause, resume, cancel and delete", async () => {
    const job = await createDiscoveryJob({ industry: "x", sources: ["url_list"], seedUrls: [siteA], targetLeadCount: 5 }, "itest");
    jobIds.push(job.id);
    await pauseJob(job.id);
    await expect(processSourceJob(job.id, "url_list")).rejects.toBeInstanceOf(DeferJob);
    const resumed = await resumeJob(job.id);
    expect(resumed.status).toBe("RUNNING");
    await cancelJob(job.id);
    await processSourceJob(job.id, "url_list"); // no-op once cancelled
    const [js] = await db.select().from(discoveryJobSources).where(eq(discoveryJobSources.jobId, job.id));
    expect(js.status).toBe("SKIPPED");
    await expect(resumeJob(job.id)).rejects.toMatchObject({ status: 409 });
    await deleteJob(job.id);
    expect(await getJob(job.id)).toBeNull();
  });

  it("recovers in-flight jobs after a worker restart", async () => {
    const job = await createDiscoveryJob({ industry: "x", sources: ["url_list"], seedUrls: [siteA], targetLeadCount: 5 }, "itest");
    jobIds.push(job.id);
    await discoverySourceQueue.obliterate({ force: true });
    expect(await recoverDiscoveryJobs()).toBeGreaterThanOrEqual(1);
    const waiting = await discoverySourceQueue.getJobs(["waiting", "delayed"]);
    expect(waiting.some((j) => j.data.jobId === job.id && j.data.sourceId === "url_list")).toBe(true);
  });

  it("an unavailable source is skipped without stopping the others; failed crawls can be retried", async () => {
    const saved = env.SEARCH_PROVIDER;
    (env as any).SEARCH_PROVIDER = "";
    const job = await createDiscoveryJob({ industry: "Construction", sources: ["url_list", "brave_search"], seedUrls: [failing], locations: [{ countryCode: "GB" }], targetLeadCount: 5, maxDepth: 0, maxPagesPerDomain: 1 }, "itest");
    jobIds.push(job.id);
    await processSourceJob(job.id, "brave_search");
    await processSourceJob(job.id, "url_list");
    (env as any).SEARCH_PROVIDER = saved;
    const [failLead] = await db.select().from(businessLeads).where(eq(businessLeads.domain, "127.0.0.4"));
    await processCrawlJob(job.id, failLead.id, { resolver });
    const [after] = await db.select().from(businessLeads).where(eq(businessLeads.id, failLead.id));
    expect(after.crawlStatus).toBe("FAILED");
    const finished = await getJob(job.id);
    expect(finished!.status).toBe("COMPLETED_WITH_WARNINGS");
    expect(finished!.warnings.join()).toMatch(/brave_search: not available/);
    const log = (await listJobEvents(job.id, 0, 500)).map((e) => `${e.level}|${e.type}|${e.message}`).join("\n");
    expect(log).toMatch(/warning\|source\|brave_search: skipped — not available/);
    expect(log).toMatch(/warning\|crawl\|127\.0\.0\.4: crawl failed/);
    expect(log).toMatch(/warning\|job\|Job completed with warnings/);

    expect(await retryJob(job.id)).toEqual({ retriedCrawls: 1 });
    const [again] = await db.select().from(businessLeads).where(eq(businessLeads.id, failLead.id));
    expect(again.crawlStatus).toBe("PENDING");
    expect((await getJob(job.id))!.status).toBe("RUNNING");
  }, 30_000);

  it("concurrent discoveries of one business create a single lead", async () => {
    const job = await createDiscoveryJob({ industry: "x", sources: ["url_list"], seedUrls: ["same-co.example"], targetLeadCount: 5 }, "itest");
    jobIds.push(job.id);
    const results = await Promise.all(
      [1, 2, 3, 4, 5].map((i) =>
        ingestBusiness(job.id, "url_list", { externalId: `c${i}`, companyName: "Concurrent Test", website: "https://same-co.example/" }, { requireWebsite: true, defaultCountry: null, recrawlDays: 7 })
      )
    );
    expect(new Set(results.map((r) => r.businessLeadId)).size).toBe(1);
    expect(results.filter((r) => r.outcome === "CREATED")).toHaveLength(1);
    expect(await db.select().from(businessLeads).where(eq(businessLeads.domain, "same-co.example"))).toHaveLength(1);
  });

  it("keyword discovery: generated queries → open knowledge search → crawl → relevance → local index", async () => {
    for (const k of await redis.keys("discovery:cache:open_knowledge_v*")) await redis.del(k);
    for (const k of await redis.keys("discovery:slowdown:*")) await redis.del(k);
    // Wikimedia APIs answered by a fake; the websites are the real local fixture servers.
    const searches: string[] = [];
    const ctx: Partial<SourceContext> = {
      fetch: async (url) => {
        const u = new URL(url);
        let body: unknown;
        if (u.hostname === "en.wikipedia.org") {
          searches.push(u.searchParams.get("gsrsearch")!);
          body = { query: { pages: [
            { title: "Alpha Builders", description: "Construction company", pageprops: { wikibase_item: "Q901" } },
            { title: "Gamma Bakery", description: "Bakery", pageprops: { wikibase_item: "Q902" } },
            { title: "Slow Builders", description: "Construction company", pageprops: { wikibase_item: "Q903" } },
          ] } };
        } else if (u.searchParams.get("ids")?.includes("Q901")) {
          body = { entities: {
            Q901: { claims: { P856: [{ mainsnak: { datavalue: { value: siteA } } }] } },
            Q902: { claims: { P856: [{ mainsnak: { datavalue: { value: failing } } }], P17: [{ mainsnak: { datavalue: { value: { id: "Q142" } } } }] } },
            Q903: { claims: { P856: [{ mainsnak: { datavalue: { value: tooMany } } }] } },
          } };
        } else body = { entities: { Q142: { claims: { P297: [{ mainsnak: { datavalue: { value: "FR" } } }] } } } };
        return { status: 200, headers: { get: () => null }, text: async () => JSON.stringify(body) };
      },
    };
    const job = await createDiscoveryJob(
      { keywords: ["Construction Companies"], sources: ["open_knowledge", "url_list"], locations: [{ countryCode: "GB" }], targetLeadCount: 10, maxDepth: 1, maxPagesPerDomain: 3 },
      "itest"
    );
    jobIds.push(job.id);
    expect(job.minRelevance).toBe(40);
    expect(job.sources).toEqual(["open_knowledge"]); // url_list without URLs was dropped, not an error
    await processSourceJob(job.id, "open_knowledge", ctx);
    expect(searches[0]).toBe("Construction Companies in UK");
    expect(new Set(searches).size).toBe(searches.length);

    const results = await db.select().from(discoveryResults).where(eq(discoveryResults.jobId, job.id));
    // The (French) bakery was rejected before crawling from its description; nothing about it entered the Lead Database.
    expect(results.find((r) => r.externalId === "wikidata:Q902")).toMatchObject({ outcome: "SKIPPED", skipReason: 'no construction evidence in its description ("Bakery")', businessLeadId: null });
    const [alphaRes] = results.filter((r) => r.externalId === "wikidata:Q901");
    const [lead] = await db.select().from(businessLeads).where(eq(businessLeads.id, alphaRes.businessLeadId!));
    expect(alphaRes.outcome).toBe("MERGED"); // the same site found by the first job
    const [slowNew] = await db.select().from(businessLeads).where(eq(businessLeads.domain, "127.0.0.5"));
    expect(slowNew.countryCode).toBeNull(); // the job's country is a filter, never stamped on a new lead

    await processCrawlJob(job.id, lead.id, { resolver });
    const [scored] = await db.select().from(discoveryResults).where(and(eq(discoveryResults.jobId, job.id), eq(discoveryResults.businessLeadId, lead.id)));
    expect(scored.relevance).toBeGreaterThanOrEqual(60);
    expect(scored.leadStatus).toBe("QUALIFIED");
    expect(scored.countryStatus).toBe("LIKELY"); // a UK phone only: likely, not confirmed
    expect(scored.relevanceReasons!.join(" ")).toMatch(/Country: UK — likely \(phone number only\)/);
    // The job's category is never copied onto a lead found by keyword search.
    expect(slowNew.category).toBeNull();
    const [crawled] = await db.select().from(businessLeads).where(eq(businessLeads.id, lead.id));
    expect(crawled.siteText).toMatch(/Construction and renovation/);

    // A site answering 429 is deferred (lead stays PENDING), not failed.
    const [slowRes] = results.filter((r) => r.externalId === "wikidata:Q903");
    await expect(processCrawlJob(job.id, slowRes.businessLeadId!, { resolver })).rejects.toMatchObject({ name: "DeferJob", delayMs: 600_000 });
    const [slowLead] = await db.select().from(businessLeads).where(eq(businessLeads.id, slowRes.businessLeadId!));
    expect(slowLead.crawlStatus).toBe("PENDING");
    const events = (await listJobEvents(job.id, 0, 500)).map((e) => `${e.type}|${e.message}`).join("\n");
    expect(events).toMatch(/plan\|Wikipedia search plan for United Kingdom: "Construction Companies in UK"/);
    expect(events).toMatch(/qualify\|REJECTED before crawl: Gamma Bakery .* no construction evidence/);
    expect(events).toMatch(/classify\|127\.0\.0\.2 — Industry: Construction \(\d+\/100\) · Type: .* · Country: UK — likely/);
    expect(events).toMatch(/qualify\|QUALIFIED 127\.0\.0\.2: Qualified as Construction/);
    expect(events).toMatch(/127\.0\.0\.5 asked us to slow down \(homepage returned HTTP 429\); trying again in 10 min/);

    // Our own index now finds the crawled business by its site text.
    const job2 = await createDiscoveryJob({ keywords: ["Renovation"], sources: ["local_index"], targetLeadCount: 5 }, "itest");
    jobIds.push(job2.id);
    await processSourceJob(job2.id, "local_index");
    const found = await db.select().from(discoveryResults).where(eq(discoveryResults.jobId, job2.id));
    expect(found.map((r) => r.businessLeadId)).toContain(lead.id);
    expect(found.find((r) => r.businessLeadId === lead.id)!.outcome).toBe("MERGED");
  }, 60_000);

  it("API: filters and auth (extension tokens are refused)", async () => {
    const app = await startApp();
    const tok = await createExtensionToken({ name: "itest-leaddb" });
    try {
      const ADMIN = process.env.ADMIN_API_TOKEN!;
      const get = (p: string, t = ADMIN) => fetch(app.base + p, { headers: { Authorization: `Bearer ${t}` } });
      const list = await (await get(`/api/lead-database/leads?jobId=${jobIds[0]}&hasEmail=true&excludeDuplicates=true&sort=score`)).json();
      expect(list.total).toBe(1);
      expect(list.leads[0]).toMatchObject({ companyName: "Alpha Builders Ltd", sources: expect.arrayContaining(["url_list", "open_knowledge", "local_index"]) });
      const detail = await (await get(`/api/lead-database/leads/${leadA.id}`)).json();
      expect(detail.contacts.length).toBeGreaterThan(0);
      expect(detail.campaigns.length).toBeGreaterThanOrEqual(1);
      expect((await get("/api/lead-database/leads?minScore=500")).status).toBe(400);
      const sources = await (await get("/api/lead-database/sources")).json();
      expect(sources.sources.map((s: { id: string }) => s.id)).toEqual(expect.arrayContaining(["url_list", "overpass", "brave_search", "instagram_business"]));
      expect(JSON.stringify(sources)).not.toMatch(/SEARCH_PROVIDER_API_KEY"\s*:\s*"[^"]/);
      expect((await get("/api/lead-database/leads", tok.token)).status).toBe(401);
      expect((await get("/api/lead-database/overview", tok.token)).status).toBe(401);
      const ev = await (await get(`/api/lead-database/jobs/${jobIds[0]}/events?after=0&limit=3`)).json();
      expect(ev.events).toHaveLength(3);
      expect(ev.lastId).toBe(ev.events[2].id);
      const more = await (await get(`/api/lead-database/jobs/${jobIds[0]}/events?after=${ev.lastId}`)).json();
      expect(more.events[0].id).toBeGreaterThan(ev.lastId);
      expect((await get(`/api/lead-database/jobs/${jobIds[0]}/events?after=-1`)).status).toBe(400);
      expect((await get(`/api/lead-database/jobs/nope/events`)).status).toBe(404);
      expect((await get(`/api/lead-database/jobs/${jobIds[0]}/events`, tok.token)).status).toBe(401);
      const csv = await (await get(`/api/lead-database/leads/export.csv?jobId=${jobIds[0]}`)).text();
      expect(csv.split("\n")[0]).toContain("company,website,email");
    } finally {
      await db.delete((await import("../../src/db/schema")).extensionTokens).where(eq((await import("../../src/db/schema")).extensionTokens.id, tok.row.id));
      await app.close();
    }
  });
});
