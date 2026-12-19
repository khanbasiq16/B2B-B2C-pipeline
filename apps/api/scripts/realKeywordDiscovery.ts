/**
 * Real end-to-end keyword discovery run (live network, real websites):
 *   npx tsx scripts/realKeywordDiscovery.ts "Leather Jacket Manufacturers" US "United States" [target]
 * Runs the source and crawl steps inline (no worker needed), then prints the
 * job's live log and the leads it kept and filtered. Writes to the configured
 * DATABASE_URL like a normal job (no emails are sent).
 */
import "dotenv/config";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "../src/db/client";
import { businessLeads, discoveryResults } from "../src/db/schema";
import { createDiscoveryJob, getJob, jobStats } from "../src/modules/leadDatabase/jobs";
import { listJobEvents } from "../src/modules/leadDatabase/jobEvents";
import { processCrawlJob, processSourceJob } from "../src/modules/leadDatabase/processors";
import { syncSourceRegistry } from "../src/modules/leadDatabase/sources/registry";
import { discoveryCrawlQueue, discoverySourceQueue } from "../src/queues/queues";
import { closeBrowser } from "../src/modules/discovery/crawler/browser";

async function main() {
  const [keyword = "Leather Jacket Manufacturers", cc = "US", country = "United States", target = "30"] = process.argv.slice(2);
  await syncSourceRegistry();
  const job = await createDiscoveryJob(
    { name: `REAL TEST: ${keyword} (${cc})`, keywords: [keyword], locations: [{ country, countryCode: cc }], sources: ["open_knowledge", "local_index"], targetLeadCount: Number(target), expandLinks: true, maxDepth: 1, maxPagesPerDomain: 6 },
    "real-test"
  );
  console.log(`job ${job.id}  minRelevance=${job.minRelevance}`);
  const t0 = Date.now();
  for (const s of job.sources) {
    // Same as the worker: a temporary source error is retried with backoff (shortened here).
    for (let attempt = 1; ; attempt++) {
      try {
        await processSourceJob(job.id, s);
        break;
      } catch (err) {
        console.log(`source ${s} attempt ${attempt} failed: ${(err as Error).message}`);
        if (attempt >= 4) break;
        await new Promise((r) => setTimeout(r, 30_000 * attempt));
      }
    }
  }
  console.log(`search done in ${Math.round((Date.now() - t0) / 1000)}s`);

  // Crawl everything the job found (and anything link discovery adds), 2 sites at a time.
  const done = new Set<string>();
  for (;;) {
    const pending = await db
      .selectDistinct({ id: businessLeads.id })
      .from(businessLeads)
      .innerJoin(discoveryResults, eq(discoveryResults.businessLeadId, businessLeads.id))
      .where(and(eq(discoveryResults.jobId, job.id), eq(businessLeads.crawlStatus, "PENDING")));
    const todo = pending.map((p) => p.id).filter((id) => !done.has(id));
    if (todo.length === 0) break;
    for (let i = 0; i < todo.length; i += 2) {
      await Promise.all(
        todo.slice(i, i + 2).map(async (id) => {
          done.add(id);
          try {
            await processCrawlJob(job.id, id);
          } catch (err) {
            console.log(`crawl error ${id}: ${(err as Error).message}`);
          }
        })
      );
    }
  }
  console.log(`crawl done in ${Math.round((Date.now() - t0) / 1000)}s`);

  // Sites that answered 429/503 were deferred (10 → 20 → 40 min), as the worker would. With
  // WAIT_DEFERRED=1, wait and retry them the same way.
  for (let round = 1; process.env.WAIT_DEFERRED === "1" && round <= 3; round++) {
    const left = await db
      .selectDistinct({ id: businessLeads.id, domain: businessLeads.domain })
      .from(businessLeads)
      .innerJoin(discoveryResults, eq(discoveryResults.businessLeadId, businessLeads.id))
      .where(and(eq(discoveryResults.jobId, job.id), eq(businessLeads.crawlStatus, "PENDING")));
    if (left.length === 0) break;
    const waitMin = 10 * 2 ** (round - 1);
    console.log(`round ${round}: ${left.length} deferred site(s) (${left.map((l) => l.domain).join(", ")}); waiting ${waitMin} min`);
    await new Promise((r) => setTimeout(r, waitMin * 60_000));
    for (const l of left) {
      try {
        await processCrawlJob(job.id, l.id);
      } catch (err) {
        console.log(`  still deferred ${l.domain}: ${(err as Error).message}`);
      }
    }
  }
  console.log(`all done in ${Math.round((Date.now() - t0) / 1000)}s`);

  const events = await listJobEvents(job.id, 0, 500);
  console.log("\n=== LIVE LOG (plan/search/relevance) ===");
  for (const e of events) if (["plan", "search", "relevance", "job"].includes(e.type)) console.log(`[${e.level}] ${e.type}: ${e.message}`);

  const rows = await db
    .select({
      name: businessLeads.companyName, domain: businessLeads.domain, email: businessLeads.email, emailStatus: businessLeads.emailStatus,
      phone: businessLeads.phone, city: businessLeads.city, state: businessLeads.state, cc: businessLeads.countryCode, crawl: businessLeads.crawlStatus,
      score: businessLeads.leadScore, relevance: discoveryResults.relevance, source: discoveryResults.sourceId, dup: businessLeads.duplicateOfId,
    })
    .from(discoveryResults)
    .innerJoin(businessLeads, eq(businessLeads.id, discoveryResults.businessLeadId))
    .where(eq(discoveryResults.jobId, job.id));
  const fmt = (r: (typeof rows)[number]) =>
    `${String(r.relevance ?? "-").padStart(3)} | ${(r.name ?? "").slice(0, 28).padEnd(28)} | ${(r.domain ?? "").padEnd(26)} | ${(r.email ?? "-").padEnd(30)} | ${(r.phone ?? "-").padEnd(13)} | ${[r.city, r.state, r.cc].filter(Boolean).join(", ").padEnd(18)} | ${r.crawl} | ${r.source}${r.dup ? " | DUP" : ""}`;
  const byRel = [...new Map(rows.map((r) => [r.domain, r])).values()].sort((a, b) => (b.relevance ?? -1) - (a.relevance ?? -1));
  console.log(`\n=== KEPT (relevance >= ${job.minRelevance}) ===`);
  byRel.filter((r) => (r.relevance ?? 100) >= job.minRelevance).forEach((r) => console.log(fmt(r)));
  console.log(`\n=== FILTERED OUT ===`);
  byRel.filter((r) => (r.relevance ?? 100) < job.minRelevance).forEach((r) => console.log(fmt(r)));
  const skipped = await db.select({ ext: discoveryResults.externalId, reason: discoveryResults.skipReason, rec: discoveryResults.record }).from(discoveryResults).where(and(eq(discoveryResults.jobId, job.id), eq(discoveryResults.outcome, "SKIPPED")));
  console.log(`\n=== SKIPPED BEFORE CRAWL (${skipped.length}) ===`);
  skipped.slice(0, 40).forEach((s) => console.log(`${(s.rec as { companyName?: string }).companyName} — ${s.reason}`));
  console.log("\n=== STATS ===", await jobStats(job.id), (await getJob(job.id))?.status);

  // The inline run already did the work: drop the queue entries it created.
  for (const q of [discoverySourceQueue, discoveryCrawlQueue]) {
    const jobs = await q.getJobs(["waiting", "delayed"]);
    await Promise.all(jobs.filter((j) => j.data?.jobId === job.id).map((j) => j.remove().catch(() => undefined)));
  }
  await closeBrowser().catch(() => undefined);
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
