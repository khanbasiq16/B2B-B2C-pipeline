import { Router } from "express";
import { and, sql, eq } from "drizzle-orm";
import { db } from "../db/client";
import { leads } from "../db/schema";

export const statsRouter = Router();

// Lead totals for the summary cards. Computed live from `leads` rather than
// read from the per-campaign counter columns, which are stage-transition
// snapshots rather than a running total. Pass ?campaignId= to scope to one
// campaign; omit it for the cross-campaign total.
statsRouter.get("/overview", async (req, res) => {
  const campaignId = typeof req.query.campaignId === "string" ? req.query.campaignId : undefined;
  const campaignRunId = typeof req.query.campaignRunId === "string" ? req.query.campaignRunId : undefined;
  const conditions = [];
  if (campaignId) conditions.push(eq(leads.campaignId, campaignId));
  if (campaignRunId) conditions.push(eq(leads.campaignRunId, campaignRunId));

  const [row] = await db
    .select({
      totalLeads: sql<number>`count(*)::int`,
      qualifiedLeads: sql<number>`count(*) filter (where ${leads.qualificationStatus} = 'QUALIFIED')::int`,
      emailsFound: sql<number>`count(*) filter (where ${leads.email} is not null)::int`,
      emailReady: sql<number>`count(*) filter (where ${leads.emailStatus} in ('READY','QUEUED'))::int`,
      emailsSent: sql<number>`count(*) filter (where ${leads.emailStatus} = 'SENT')::int`,
      replies: sql<number>`count(*) filter (where ${leads.emailStatus} = 'REPLIED')::int`,
      failed: sql<number>`count(*) filter (where ${leads.emailStatus} = 'FAILED')::int`,
      unsubscribed: sql<number>`count(*) filter (where ${leads.unsubscribeStatus} = true)::int`,
    })
    .from(leads)
    .where(conditions.length > 0 ? and(...conditions) : undefined);

  res.json({ stats: row });
});
