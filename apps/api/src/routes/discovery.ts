import express, { Router } from "express";
import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import { db } from "../db/client";
import {
  advertisingEvidence,
  businessContacts,
  businessSources,
  campaigns,
  discoveryCaptures,
  leadIdentityMatches,
  leads,
  retentionRuns,
  scraperConfigs,
  websiteCrawls,
} from "../db/schema";
import { env } from "../lib/env";
import { isTestMode } from "../lib/sendingMode";
import { logger } from "../lib/logger";
import { CAPTURE_BODY_LIMIT, handleCapture } from "./extension";
import { runRetention, settingsFromEnv } from "../modules/retention/retention";

const log = logger.child({ module: "routes:discovery" });
export const discoveryRouter = Router();

/** Captured result pages can be a few MB; only this route accepts large bodies. */
// Admin/dashboard capture (session or master token). The Chrome extension
// uses /api/ext/captures with its own scoped token instead.
discoveryRouter.post("/captures", express.json({ limit: CAPTURE_BODY_LIMIT }), handleCapture);

discoveryRouter.get("/captures", async (req, res, next) => {
  try {
    const campaignId = typeof req.query.campaignId === "string" ? req.query.campaignId : null;
    if (!campaignId) return res.status(400).json({ error: "campaignId is required" });
    const rows = await db
      .select({
        id: discoveryCaptures.id,
        campaignRunId: discoveryCaptures.campaignRunId,
        query: discoveryCaptures.query,
        pageUrl: discoveryCaptures.pageUrl,
        capturedAt: discoveryCaptures.capturedAt,
        organicCount: discoveryCaptures.organicCount,
        sponsoredCount: discoveryCaptures.sponsoredCount,
        leadsCreated: discoveryCaptures.leadsCreated,
        leadsMerged: discoveryCaptures.leadsMerged,
        skippedCount: discoveryCaptures.skippedCount,
        warning: discoveryCaptures.warning,
      })
      .from(discoveryCaptures)
      .where(eq(discoveryCaptures.campaignId, campaignId))
      .orderBy(desc(discoveryCaptures.capturedAt))
      .limit(200);
    res.json({ captures: rows });
  } catch (err) {
    next(err);
  }
});

discoveryRouter.get("/campaigns/:id/summary", async (req, res, next) => {
  try {
    const campaignId = req.params.id;
    const [campaign] = await db.select().from(campaigns).where(eq(campaigns.id, campaignId));
    if (!campaign) return res.status(404).json({ error: "not found" });
    const runId = campaign.currentCampaignRunId;
    const runFilter = runId ? eq(leads.campaignRunId, runId) : undefined;

    const [captureStats] = await db
      .select({
        captures: sql<number>`count(*)::int`,
        organic: sql<number>`coalesce(sum(${discoveryCaptures.organicCount}),0)::int`,
        sponsored: sql<number>`coalesce(sum(${discoveryCaptures.sponsoredCount}),0)::int`,
        skipped: sql<number>`coalesce(sum(${discoveryCaptures.skippedCount}),0)::int`,
        merged: sql<number>`coalesce(sum(${discoveryCaptures.leadsMerged}),0)::int`,
      })
      .from(discoveryCaptures)
      .where(and(eq(discoveryCaptures.campaignId, campaignId), runId ? eq(discoveryCaptures.campaignRunId, runId) : undefined));

    const [leadStats] = await db
      .select({
        leads: sql<number>`count(*)::int`,
        crawlPending: sql<number>`count(*) filter (where ${leads.scrapeStatus} = 'PENDING')::int`,
        crawled: sql<number>`count(*) filter (where ${leads.scrapeStatus} = 'SCRAPED')::int`,
        crawlFailed: sql<number>`count(*) filter (where ${leads.scrapeStatus} = 'FAILED')::int`,
        withEmail: sql<number>`count(*) filter (where ${leads.email} is not null)::int`,
        withPhone: sql<number>`count(*) filter (where ${leads.phone} is not null)::int`,
      })
      .from(leads)
      .where(and(eq(leads.campaignId, campaignId), runFilter));

    const [adStats] = await db
      .select({
        verifiedAdvertisers: sql<number>`count(distinct ${advertisingEvidence.domain}) filter (where ${advertisingEvidence.status} = 'VERIFIED')::int`,
        adObservations: sql<number>`count(*)::int`,
      })
      .from(advertisingEvidence)
      .leftJoin(discoveryCaptures, eq(advertisingEvidence.captureId, discoveryCaptures.id))
      .where(and(eq(advertisingEvidence.campaignId, campaignId), runId ? eq(discoveryCaptures.campaignRunId, runId) : undefined));

    res.json({
      discoveryMode: campaign.discoveryMode,
      status: campaign.status,
      targetLeadCount: campaign.targetLeadCount,
      ...captureStats,
      ...leadStats,
      ...adStats,
    });
  } catch (err) {
    next(err);
  }
});

discoveryRouter.get("/campaigns/:id/advertisers", async (req, res, next) => {
  try {
    const rows = await db
      .select({
        id: advertisingEvidence.id,
        leadId: advertisingEvidence.leadId,
        companyName: leads.companyName,
        status: advertisingEvidence.status,
        category: advertisingEvidence.category,
        advertiserName: advertisingEvidence.advertiserName,
        adHeadline: advertisingEvidence.adHeadline,
        adDescription: advertisingEvidence.adDescription,
        displayUrl: advertisingEvidence.displayUrl,
        landingPageUrl: advertisingEvidence.landingPageUrl,
        domain: advertisingEvidence.domain,
        sourceQuery: advertisingEvidence.sourceQuery,
        verificationMethod: advertisingEvidence.verificationMethod,
        observedAt: advertisingEvidence.observedAt,
      })
      .from(advertisingEvidence)
      .leftJoin(leads, eq(advertisingEvidence.leadId, leads.id))
      .where(eq(advertisingEvidence.campaignId, req.params.id))
      .orderBy(desc(advertisingEvidence.observedAt))
      .limit(500);
    res.json({ advertisers: rows });
  } catch (err) {
    next(err);
  }
});

/** Everything the discovery engine knows about one lead, with provenance. */
discoveryRouter.get("/leads/:id/evidence", async (req, res, next) => {
  try {
    const leadId = req.params.id;
    const [lead] = await db
      .select({ id: leads.id, duplicateOfLeadId: leads.duplicateOfLeadId, domain: leads.domain, scrapeStatus: leads.scrapeStatus, source: leads.source })
      .from(leads)
      .where(eq(leads.id, leadId));
    if (!lead) return res.status(404).json({ error: "lead not found" });
    const [sources, ads, crawls, contacts, matches] = await Promise.all([
      db
        .select({
          id: businessSources.id,
          sourceType: businessSources.sourceType,
          position: businessSources.position,
          title: businessSources.title,
          snippet: businessSources.snippet,
          url: businessSources.url,
          domain: businessSources.domain,
          outcome: businessSources.outcome,
          skipReason: businessSources.skipReason,
          details: businessSources.details,
          observedAt: businessSources.observedAt,
          captureId: businessSources.captureId,
          query: discoveryCaptures.query,
          pageUrl: discoveryCaptures.pageUrl,
          capturedAt: discoveryCaptures.capturedAt,
        })
        .from(businessSources)
        .leftJoin(discoveryCaptures, eq(businessSources.captureId, discoveryCaptures.id))
        .where(eq(businessSources.leadId, leadId))
        .orderBy(desc(businessSources.observedAt)),
      db
        .select({
          id: advertisingEvidence.id,
          status: advertisingEvidence.status,
          category: advertisingEvidence.category,
          advertiserName: advertisingEvidence.advertiserName,
          adHeadline: advertisingEvidence.adHeadline,
          adDescription: advertisingEvidence.adDescription,
          displayUrl: advertisingEvidence.displayUrl,
          landingPageUrl: advertisingEvidence.landingPageUrl,
          sourceQuery: advertisingEvidence.sourceQuery,
          verificationMethod: advertisingEvidence.verificationMethod,
          observedAt: advertisingEvidence.observedAt,
          hasEvidenceHtml: sql<boolean>`${advertisingEvidence.evidenceHtml} is not null`,
          evidencePurgedAt: advertisingEvidence.evidencePurgedAt,
        })
        .from(advertisingEvidence)
        .where(eq(advertisingEvidence.leadId, leadId))
        .orderBy(desc(advertisingEvidence.observedAt)),
      db.select().from(websiteCrawls).where(eq(websiteCrawls.leadId, leadId)).orderBy(desc(websiteCrawls.startedAt)).limit(5),
      db.select().from(businessContacts).where(eq(businessContacts.leadId, leadId)),
      db
        .select()
        .from(leadIdentityMatches)
        .where(or(eq(leadIdentityMatches.leadId, leadId), eq(leadIdentityMatches.matchedLeadId, leadId))),
    ]);
    const relatedIds = [...new Set(matches.flatMap((m) => [m.leadId, m.matchedLeadId]).concat(lead.duplicateOfLeadId ? [lead.duplicateOfLeadId] : []))].filter(
      (id) => id !== leadId
    );
    const related = relatedIds.length
      ? await db.select({ id: leads.id, companyName: leads.companyName, domain: leads.domain }).from(leads).where(inArray(leads.id, relatedIds))
      : [];
    res.json({ lead, sources, advertising: ads, crawls, contacts, identityMatches: matches, relatedLeads: related });
  } catch (err) {
    next(err);
  }
});

/**
 * Raw ad HTML for inspection. Returned as a JSON string with
 * Content-Security-Policy "default-src 'none'" so it can only be shown as
 * text, never executed; the dashboard renders it in a <pre>.
 */
discoveryRouter.get("/evidence/ads/:id", async (req, res, next) => {
  try {
    const [row] = await db
      .select({
        id: advertisingEvidence.id,
        status: advertisingEvidence.status,
        verificationMethod: advertisingEvidence.verificationMethod,
        sourceQuery: advertisingEvidence.sourceQuery,
        sourceUrl: advertisingEvidence.sourceUrl,
        observedAt: advertisingEvidence.observedAt,
        evidenceHtml: advertisingEvidence.evidenceHtml,
        evidencePurgedAt: advertisingEvidence.evidencePurgedAt,
      })
      .from(advertisingEvidence)
      .where(eq(advertisingEvidence.id, req.params.id));
    if (!row) return res.status(404).json({ error: "evidence not found" });
    res.setHeader("Content-Security-Policy", "default-src 'none'");
    res.json(row);
  } catch (err) {
    next(err);
  }
});

discoveryRouter.get("/campaigns/:id/identity-matches", async (req, res, next) => {
  try {
    const rows = await db
      .select()
      .from(leadIdentityMatches)
      .where(eq(leadIdentityMatches.campaignId, req.params.id))
      .orderBy(desc(leadIdentityMatches.createdAt))
      .limit(500);
    res.json({ matches: rows });
  } catch (err) {
    next(err);
  }
});

discoveryRouter.get("/retention/runs", async (_req, res, next) => {
  try {
    const rows = await db.select().from(retentionRuns).orderBy(desc(retentionRuns.startedAt)).limit(50);
    res.json({ runs: rows, settings: settingsFromEnv(), scheduled: env.RETENTION_ENABLED, scheduledDryRun: env.RETENTION_DRY_RUN });
  } catch (err) {
    next(err);
  }
});

/** Manual retention run; dry run unless { "apply": true } is sent. */
discoveryRouter.post("/retention/run", async (req, res, next) => {
  try {
    const apply = req.body?.apply === true;
    res.json(await runRetention({ dryRun: !apply, trigger: "api" }));
  } catch (err) {
    next(err);
  }
});

discoveryRouter.get("/providers", async (_req, res, next) => {
  try {
    const [apify] = await db
      .select({ active: sql<number>`count(*) filter (where ${scraperConfigs.isActive})::int` })
      .from(scraperConfigs);
    res.json({
      providers: [
        {
          id: "google_search_extension",
          label: "Google Search (Chrome extension)",
          available: true,
          automatic: false,
          note: "You search Google in your own Chrome; the extension sends the result page. Separates organic results from Sponsored ads.",
        },
        {
          id: "website_crawler",
          label: "Custom website crawler",
          available: true,
          automatic: true,
          note: `Respects robots.txt; up to ${env.CRAWLER_MAX_PAGES_PER_DOMAIN} pages per site, depth ${env.CRAWLER_MAX_DEPTH}.`,
        },
        {
          id: "apify",
          label: "Apify actors (legacy)",
          available: (apify?.active ?? 0) > 0 || Boolean(env.APIFY_API_TOKEN),
          automatic: true,
          note: "Existing scraper configs. Used by campaigns with discovery mode 'apify'.",
        },
      ],
      testMode: await isTestMode(),
    });
  } catch (err) {
    next(err);
  }
});
