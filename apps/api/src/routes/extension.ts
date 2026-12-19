import express, { Router, type NextFunction, type Response } from "express";
import { and, desc, eq, inArray } from "drizzle-orm";
import { searchCaptureSchema } from "@leadgen/shared";
import { db } from "../db/client";
import { campaigns } from "../db/schema";
import { env } from "../lib/env";
import { logger } from "../lib/logger";
import { redis } from "../lib/redis";
import { requireExtensionScope, type ExtensionRequest } from "../middleware/extensionAuth";
import { rateLimit } from "../middleware/rateLimit";
import { CAPTURE_OPEN_STATUSES, CaptureError, ingestSearchCapture } from "../modules/discovery/search/captureIngest";

const log = logger.child({ module: "routes:extension" });

/**
 * The only API surface reachable with a Chrome-extension token. Mounted at
 * /api/ext. Nothing here can change campaigns, send email or read leads.
 */
export const extensionRouter = Router();

export const CAPTURE_BODY_LIMIT = "8mb";

const perToken = (req: ExtensionRequest) => req.extensionToken?.id ?? null;
const readLimiter = rateLimit({ redis, name: "ext-read", windowMs: 60_000, max: env.EXTENSION_READS_PER_MINUTE, key: perToken as any });
const captureLimiter = rateLimit({ redis, name: "ext-capture", windowMs: 60_000, max: env.EXTENSION_CAPTURES_PER_MINUTE, key: perToken as any });

extensionRouter.get("/whoami", requireExtensionScope("discovery:campaigns:read"), readLimiter, (req: ExtensionRequest, res) => {
  res.json({ name: req.extensionToken!.name, scopes: req.extensionToken!.scopes, expiresAt: req.extensionToken!.expiresAt });
});

/** Campaigns that can currently receive captures — minimal fields only. */
extensionRouter.get("/campaigns", requireExtensionScope("discovery:campaigns:read"), readLimiter, async (_req, res, next) => {
  try {
    const rows = await db
      .select({ id: campaigns.id, name: campaigns.name, status: campaigns.status, targetLeadCount: campaigns.targetLeadCount })
      .from(campaigns)
      .where(and(eq(campaigns.discoveryMode, "search_capture"), inArray(campaigns.status, [...CAPTURE_OPEN_STATUSES])))
      .orderBy(desc(campaigns.createdAt))
      .limit(100);
    res.json({ campaigns: rows });
  } catch (err) {
    next(err);
  }
});

/** Shared by /api/ext/captures (extension token) and /api/discovery/captures (admin). */
export async function handleCapture(req: express.Request, res: Response, next: NextFunction) {
  const parsed = searchCaptureSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid input", details: parsed.error.flatten() });
  try {
    const summary = await ingestSearchCapture(parsed.data);
    res.status(summary.duplicate ? 200 : 201).json(summary);
  } catch (err) {
    if (err instanceof CaptureError) return res.status(err.status).json({ error: err.message });
    log.error({ err: (err as Error).message, campaignId: parsed.data.campaignId }, "capture ingest failed");
    next(err);
  }
}

extensionRouter.post(
  "/captures",
  requireExtensionScope("discovery:capture"),
  captureLimiter,
  express.json({ limit: CAPTURE_BODY_LIMIT }),
  handleCapture
);
