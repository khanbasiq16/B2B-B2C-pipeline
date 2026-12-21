import { eq } from "drizzle-orm";
import { db } from "../../../db/client";
import { businessContacts, leads, websiteCrawls } from "../../../db/schema";
import { env } from "../../../lib/env";
import { logger } from "../../../lib/logger";
import { redis } from "../../../lib/redis";
import { recordLeadEvent } from "../../../services/leadEvents";
import { crawlWebsite, type CrawlConfig, type CrawlResult } from "./websiteCrawler";
import { leadUpdateFromCrawl } from "./leadMerge";
import { resolveLeadIdentity } from "../identity/resolver";

const log = logger.child({ module: "discovery:crawlLead" });

export class DomainBusyError extends Error {
  constructor(public domain: string) {
    super(`another crawl of ${domain} is running`);
  }
}

export function crawlConfigFromEnv(): CrawlConfig {
  return {
    userAgent: env.CRAWLER_USER_AGENT,
    maxDepth: env.CRAWLER_MAX_DEPTH,
    maxPages: env.CRAWLER_MAX_PAGES_PER_DOMAIN,
    timeoutMs: env.CRAWLER_REQUEST_TIMEOUT_MS,
    maxHtmlBytes: env.CRAWLER_MAX_HTML_BYTES,
    delayMs: env.CRAWLER_DELAY_MS,
    browserFallback: env.CRAWLER_BROWSER_FALLBACK,
  };
}

/**
 * One crawl per domain at a time across all workers, so two campaigns that
 * found the same business never hit its site in parallel.
 */
export async function withDomainLock<T>(domain: string, ttlMs: number, fn: () => Promise<T>): Promise<T> {
  const key = `crawl-lock:${domain}`;
  const token = `${process.pid}-${Date.now()}-${Math.random()}`;
  const ok = await redis.set(key, token, "PX", ttlMs, "NX");
  if (!ok) throw new DomainBusyError(domain);
  try {
    return await fn();
  } finally {
    // Release only our own lock (it may have expired and been re-taken).
    await redis.eval(
      "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
      1,
      key,
      token
    );
  }
}

export async function crawlLead(
  leadId: string,
  options: { updateScrapeStatus?: boolean } = {}
): Promise<CrawlResult | null> {
  const updateScrapeStatus = options.updateScrapeStatus ?? true;
  const [lead] = await db.select().from(leads).where(eq(leads.id, leadId));
  if (!lead) return null;
  if (updateScrapeStatus && lead.scrapeStatus !== "PENDING") return null; // already crawled (idempotent re-run)
  if (!lead.website || !lead.domain) {
    if (updateScrapeStatus) {
      await db
        .update(leads)
        .set({ scrapeStatus: "FAILED", lastError: "no website to crawl", updatedAt: new Date() })
        .where(eq(leads.id, leadId));
    }
    return null;
  }

  const cfg = crawlConfigFromEnv();
  const ttl = cfg.maxPages * (cfg.timeoutMs + cfg.delayMs) + 60_000;
  return withDomainLock(lead.domain, ttl, async () => {
    const [crawl] = await db
      .insert(websiteCrawls)
      .values({ leadId, campaignId: lead.campaignId, domain: lead.domain!, startUrl: lead.website!, status: "RUNNING" })
      .returning();

    let result: CrawlResult;
    try {
      result = await crawlWebsite(lead.website!, cfg);
    } catch (err) {
      // Never leave a crawl row RUNNING: record the failure, then let the job retry.
      await db
        .update(websiteCrawls)
        .set({ status: "FAILED", error: (err as Error).message.slice(0, 500), completedAt: new Date() })
        .where(eq(websiteCrawls.id, crawl.id));
      throw err;
    }

    await db
      .update(websiteCrawls)
      .set({
        status: result.status,
        pagesCrawled: result.pages.length,
        pages: result.pages,
        extracted: {
          emails: result.emails,
          phones: result.phones,
          social: result.social,
          businessName: result.businessName,
          title: result.title,
          description: result.description,
          address: result.address,
          contactPageUrl: result.contactPageUrl,
          aboutPageUrl: result.aboutPageUrl,
          finalUrl: result.finalUrl,
        },
        error: result.error ?? null,
        completedAt: new Date(),
      })
      .where(eq(websiteCrawls.id, crawl.id));

    const contactRows = [
      ...result.emails.map((e) => ({
        leadId,
        crawlId: crawl.id,
        type: "EMAIL",
        value: e.email,
        normalized: e.email,
        sourcePage: e.sourcePage,
        extractionMethod: e.method,
      })),
      ...result.phones.map((p) => ({
        leadId,
        crawlId: crawl.id,
        type: "PHONE",
        value: p.original,
        normalized: p.e164,
        sourcePage: p.sourcePage,
        extractionMethod: p.method,
      })),
      ...Object.entries(result.social).map(([network, url]) => ({
        leadId,
        crawlId: crawl.id,
        type: "SOCIAL",
        value: url!,
        normalized: `${network}:${url}`,
        sourcePage: result.finalUrl,
        extractionMethod: "link",
      })),
    ];
    if (contactRows.length > 0) await db.insert(businessContacts).values(contactRows).onConflictDoNothing();

    const ok = result.status === "COMPLETED";
    const fields = leadUpdateFromCrawl(lead, result);
    await db
      .update(leads)
      .set({
        ...fields,
        ...(updateScrapeStatus ? { scrapeStatus: ok ? "SCRAPED" : "FAILED" } : {}),
        lastError: ok ? lead.lastError : `Website crawl: ${result.error ?? result.status}`,
        updatedAt: new Date(),
      })
      .where(eq(leads.id, leadId));

    if (updateScrapeStatus) {
      const email = fields.email ?? lead.email;
      await recordLeadEvent({
        campaignId: lead.campaignId,
        campaignRunId: lead.campaignRunId,
        leadId,
        status: email ? "Email Found" : ok ? "Email Missing" : "Error",
        message: ok
          ? `Crawled ${result.pages.length} page(s) of ${lead.domain}: ${result.emails.length} email(s), ${result.phones.length} phone(s)${email ? ` — using ${email}` : ""}`
          : `Crawl of ${lead.domain} ${result.status === "BLOCKED_BY_ROBOTS" ? "blocked by robots.txt" : "failed"}: ${result.error ?? ""}`,
        payload: { crawlId: crawl.id, pages: result.pages.length, status: result.status },
      });
    }
    log.info({ leadId, domain: lead.domain, status: result.status, pages: result.pages.length, emails: result.emails.length }, "website crawled");

    // Same business behind a different domain? Failures here must not fail the crawl.
    try {
      await resolveLeadIdentity(leadId);
    } catch (err) {
      log.error({ leadId, err: (err as Error).message }, "identity resolution failed");
    }
    return result;
  });
}
