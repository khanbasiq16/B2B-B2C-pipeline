import { and, eq, isNull, ne, or, sql } from "drizzle-orm";
import { db } from "../../../db/client";
import { leadIdentityMatches, leads } from "../../../db/schema";
import { logger } from "../../../lib/logger";
import { recordLeadEvent } from "../../../services/leadEvents";
import { scoreMatch, type MatchDecision } from "./matching";

const log = logger.child({ module: "discovery:identity" });

type Lead = typeof leads.$inferSelect;

export interface ResolutionOutcome {
  matchedLeadId: string;
  decision: Exclude<MatchDecision, "NONE">;
  score: number;
}

function sourcesUnion(a: Lead["leadSources"], b: Lead["leadSources"]) {
  const out = [...(a ?? [])];
  for (const s of b ?? []) {
    if (!out.some((x) => x.runId === s.runId && x.scraperName === s.scraperName)) out.push(s);
  }
  return out;
}

/**
 * Compares a freshly enriched lead with the other leads of the same campaign
 * run. Same-domain duplicates are already prevented by the unique index, so
 * this looks for the same business behind a different domain.
 *
 * - MERGE: the newer lead of the pair is marked duplicate_of the older one,
 *   disqualified (never emailed twice), and its sources and missing contact
 *   fields are folded into the older lead.
 * - FLAG: both leads are kept; the pair is recorded for review.
 *
 * Runs in a transaction that locks both rows in id order, and the pair is
 * always stored as (newer, older), so two crawls finishing at the same time
 * reach the same single decision.
 */
export async function resolveLeadIdentity(leadId: string): Promise<ResolutionOutcome[]> {
  const [lead] = await db.select().from(leads).where(eq(leads.id, leadId));
  if (!lead || lead.duplicateOfLeadId) return [];

  const keys = [
    lead.phone ? eq(leads.phone, lead.phone) : undefined,
    lead.email ? eq(leads.email, lead.email) : undefined,
    lead.facebook ? eq(leads.facebook, lead.facebook) : undefined,
    lead.instagram ? eq(leads.instagram, lead.instagram) : undefined,
    lead.linkedin ? eq(leads.linkedin, lead.linkedin) : undefined,
  ].filter(Boolean);
  if (keys.length === 0) return [];

  const candidates = await db
    .select()
    .from(leads)
    .where(
      and(
        eq(leads.campaignId, lead.campaignId),
        lead.campaignRunId ? eq(leads.campaignRunId, lead.campaignRunId) : undefined,
        ne(leads.id, lead.id),
        isNull(leads.duplicateOfLeadId),
        or(...(keys as any[]))
      )
    )
    .limit(20);

  const outcomes: ResolutionOutcome[] = [];
  for (const other of candidates) {
    const { score, signals, decision } = scoreMatch(lead, other);
    if (decision === "NONE") continue;

    const [older, newer] =
      lead.createdAt.getTime() < other.createdAt.getTime() || (lead.createdAt.getTime() === other.createdAt.getTime() && lead.id < other.id)
        ? [lead, other]
        : [other, lead];

    const applied = await db.transaction(async (tx) => {
      // Lock both rows in a stable order to avoid deadlocks.
      const ids = [older.id, newer.id].sort();
      await tx.execute(sql`select id from leads where id in (${ids[0]}, ${ids[1]}) order by id for update`);
      const [freshNewer] = await tx.select().from(leads).where(eq(leads.id, newer.id));
      const [freshOlder] = await tx.select().from(leads).where(eq(leads.id, older.id));
      if (!freshNewer || !freshOlder || freshNewer.duplicateOfLeadId || freshOlder.duplicateOfLeadId) return false;

      const inserted = await tx
        .insert(leadIdentityMatches)
        .values({
          campaignId: lead.campaignId,
          leadId: newer.id,
          matchedLeadId: older.id,
          score,
          signals,
          decision: decision === "MERGE" ? "MERGED" : "FLAGGED",
        })
        .onConflictDoNothing()
        .returning({ id: leadIdentityMatches.id });
      if (inserted.length === 0) return false;

      if (decision === "MERGE") {
        await tx
          .update(leads)
          .set({
            email: freshOlder.email ?? freshNewer.email,
            phone: freshOlder.phone ?? freshNewer.phone,
            facebook: freshOlder.facebook ?? freshNewer.facebook,
            instagram: freshOlder.instagram ?? freshNewer.instagram,
            linkedin: freshOlder.linkedin ?? freshNewer.linkedin,
            leadSources: sourcesUnion(freshOlder.leadSources, freshNewer.leadSources),
            updatedAt: new Date(),
          })
          .where(eq(leads.id, freshOlder.id));
        await tx
          .update(leads)
          .set({
            duplicateOfLeadId: freshOlder.id,
            qualificationStatus: "DISQUALIFIED",
            lastError: `Duplicate of ${freshOlder.companyName} (${signals.map((s) => s.signal).join(", ")}; score ${score})`,
            updatedAt: new Date(),
          })
          .where(eq(leads.id, freshNewer.id));
      }
      return true;
    });

    if (!applied) continue;
    outcomes.push({ matchedLeadId: other.id, decision, score });
    await recordLeadEvent({
      campaignId: lead.campaignId,
      campaignRunId: lead.campaignRunId,
      leadId: newer.id,
      status: decision === "MERGE" ? "Skipped" : "Campaign Updated",
      message:
        decision === "MERGE"
          ? `${newer.companyName} is the same business as ${older.companyName}; merged (score ${score})`
          : `${newer.companyName} may be the same business as ${older.companyName}; flagged for review (score ${score})`,
      payload: { signals, score, olderLeadId: older.id },
    });
    log.info({ leadId: newer.id, matchedLeadId: older.id, decision, score }, "identity match");
    if (decision === "MERGE" && newer.id === lead.id) break; // this lead is now a duplicate
  }
  return outcomes;
}
