import { and, asc, desc, eq, gt } from "drizzle-orm";
import { db } from "../../db/client";
import { discoveryJobEvents } from "../../db/schema";
import { logger } from "../../lib/logger";

const log = logger.child({ module: "leadDatabase:events" });

export type JobEventLevel = "info" | "success" | "warning" | "error";
export type JobEventType = "job" | "plan" | "source" | "search" | "lead" | "crawl" | "relevance" | "retry" | "classify" | "qualify";

/** Appends one line to a job's live log. Never throws: logging must not break discovery. */
export async function logJobEvent(jobId: string, level: JobEventLevel, type: JobEventType, message: string, payload?: Record<string, unknown>) {
  try {
    await db.insert(discoveryJobEvents).values({ jobId, level, type, message: message.slice(0, 1000), payload });
  } catch (err) {
    log.warn({ jobId, err: (err as Error).message }, "could not record job event");
  }
}

/**
 * Events after a cursor (event id), oldest first. Without a cursor, the latest
 * `limit` events (still oldest first), so a long job's log opens at its tail.
 */
export async function listJobEvents(jobId: string, afterId: number | null = null, limit = 200) {
  const n = Math.min(Math.max(limit, 1), 500);
  if (afterId === null) {
    const rows = await db.select().from(discoveryJobEvents).where(eq(discoveryJobEvents.jobId, jobId)).orderBy(desc(discoveryJobEvents.id)).limit(n);
    return rows.reverse();
  }
  return db
    .select()
    .from(discoveryJobEvents)
    .where(and(eq(discoveryJobEvents.jobId, jobId), gt(discoveryJobEvents.id, afterId)))
    .orderBy(asc(discoveryJobEvents.id))
    .limit(n);
}
