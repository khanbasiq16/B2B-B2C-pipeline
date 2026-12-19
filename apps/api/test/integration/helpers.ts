import "dotenv/config";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { inArray } from "drizzle-orm";
import { db } from "../../src/db/client";
import { campaigns, extensionTokens } from "../../src/db/schema";

/** Set SKIP_DB_TESTS=1 to skip tests that need Postgres + Redis. */
export const DB_TESTS = process.env.SKIP_DB_TESTS !== "1";

export async function startApp(): Promise<{ base: string; close: () => Promise<void> }> {
  const { createApp } = await import("../../src/app");
  const server: Server = await new Promise((resolve) => {
    const s = createApp().listen(0, "127.0.0.1", () => resolve(s));
  });
  return {
    base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => new Promise((r) => server.close(() => r())),
  };
}

export async function createCampaign(overrides: Partial<typeof campaigns.$inferInsert> = {}) {
  const [c] = await db
    .insert(campaigns)
    .values({ name: `itest ${Date.now()}`, industry: "Roofing", location: "Dallas, TX", targetLeadCount: 10, testMode: true, ...overrides })
    .returning();
  return c;
}

/** Deletes test campaigns (cascades to leads, captures, evidence, crawls) and tokens. */
export async function cleanup(campaignIds: string[], tokenIds: string[] = []) {
  if (campaignIds.length) await db.delete(campaigns).where(inArray(campaigns.id, campaignIds));
  if (tokenIds.length) await db.delete(extensionTokens).where(inArray(extensionTokens.id, tokenIds));
}
