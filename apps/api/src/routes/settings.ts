import { Router } from "express";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/client";
import { campaigns } from "../db/schema";
import { redis } from "../lib/redis";
import { getSendingMode, LIVE_CONFIRMATION, setTestMode } from "../lib/sendingMode";
import { rateLimit } from "../middleware/rateLimit";

/** Admin-only runtime settings (mounted behind requireAuth). */
export const settingsRouter = Router();

const actor = (req: any) => (req.session?.user as string | undefined) ?? "api-token";
const limiter = rateLimit({ redis, name: "settings-write", windowMs: 60_000, max: 10, key: (req) => actor(req) });

/** Campaigns that would really send as soon as TEST_MODE is off. */
async function liveCampaigns() {
  return db
    .select({ id: campaigns.id, name: campaigns.name, status: campaigns.status })
    .from(campaigns)
    .where(and(eq(campaigns.testMode, false), inArray(campaigns.status, ["DRAFT", "SCRAPING", "ENRICHING", "QUALIFYING", "GENERATING_EMAILS", "SENDING", "PAUSED"])));
}

settingsRouter.get("/sending-mode", async (_req, res, next) => {
  try {
    res.json({ ...(await getSendingMode()), liveCampaigns: await liveCampaigns(), confirmPhrase: LIVE_CONFIRMATION });
  } catch (err) {
    next(err);
  }
});

const bodySchema = z.object({ testMode: z.boolean(), confirm: z.string().optional() });

/**
 * Turning TEST_MODE on is always allowed. Turning it off (real sending)
 * requires the exact confirmation phrase.
 */
settingsRouter.put("/sending-mode", limiter, async (req, res, next) => {
  const parsed = bodySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "testMode (boolean) is required" });
  if (!parsed.data.testMode && parsed.data.confirm !== LIVE_CONFIRMATION) {
    return res.status(400).json({ error: `type "${LIVE_CONFIRMATION}" to turn TEST_MODE off` });
  }
  try {
    const info = await setTestMode(parsed.data.testMode, actor(req));
    res.json({ ...info, liveCampaigns: await liveCampaigns(), confirmPhrase: LIVE_CONFIRMATION });
  } catch (err) {
    next(err);
  }
});
