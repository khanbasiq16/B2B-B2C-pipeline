import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "../../src/db/client";
import { appSettings, emailEvents, extensionTokens, leads } from "../../src/db/schema";
import { env } from "../../src/lib/env";
import { createExtensionToken } from "../../src/lib/extensionTokens";
import { clearSendingModeCache, getSendingMode, isTestMode, setTestMode } from "../../src/lib/sendingMode";
import { sendLeadEmail } from "../../src/email/send";
import { cleanup, createCampaign, DB_TESTS, startApp } from "./helpers";

describe.runIf(DB_TESTS)("dashboard TEST_MODE switch (real Postgres)", () => {
  let app: Awaited<ReturnType<typeof startApp>>;
  let saved: typeof appSettings.$inferSelect | undefined;
  const savedEnv = env.TEST_MODE;
  const campaignIds: string[] = [];
  const ADMIN = process.env.ADMIN_API_TOKEN!;
  const call = (method: string, path: string, body?: unknown, token = ADMIN) =>
    fetch(app.base + path, { method, headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) });

  beforeAll(async () => {
    app = await startApp();
    [saved] = await db.select().from(appSettings).where(eq(appSettings.key, "test_mode"));
  });
  afterAll(async () => {
    // Put the developer's setting back exactly as it was.
    await db.delete(appSettings).where(eq(appSettings.key, "test_mode"));
    if (saved) await db.insert(appSettings).values(saved);
    (env as any).TEST_MODE = savedEnv;
    clearSendingModeCache();
    await cleanup(campaignIds);
    await app.close();
  });

  it("falls back to the env value until set from the dashboard", async () => {
    await db.delete(appSettings).where(eq(appSettings.key, "test_mode"));
    (env as any).TEST_MODE = true;
    clearSendingModeCache();
    expect(await getSendingMode()).toMatchObject({ testMode: true, source: "env" });
  });

  it("turning it OFF needs the typed confirmation; ON never does; extension tokens are refused", async () => {
    expect((await call("PUT", "/api/settings/sending-mode", { testMode: false })).status).toBe(400);
    expect((await call("PUT", "/api/settings/sending-mode", { testMode: false, confirm: "yes" })).status).toBe(400);
    const tok = await createExtensionToken({ name: "itest-settings" });
    try {
      expect((await call("PUT", "/api/settings/sending-mode", { testMode: true }, tok.token)).status).toBe(401);
    } finally {
      await db.delete(extensionTokens).where(eq(extensionTokens.id, tok.row.id));
    }
    const off = await (await call("PUT", "/api/settings/sending-mode", { testMode: false, confirm: "SEND REAL EMAILS" })).json();
    expect(off).toMatchObject({ testMode: false, source: "dashboard", updatedBy: "api-token" });
    expect(Array.isArray(off.liveCampaigns)).toBe(true);
    clearSendingModeCache();
    expect((await (await fetch(app.base + "/health")).json()).testMode).toBe(false);
    const on = await (await call("PUT", "/api/settings/sending-mode", { testMode: true })).json();
    expect(on.testMode).toBe(true);
    clearSendingModeCache();
    expect((await (await fetch(app.base + "/health")).json()).testMode).toBe(true);
  });

  it("the dashboard switch overrides env: ON forces simulation even for a LIVE campaign", async () => {
    (env as any).TEST_MODE = false;
    await setTestMode(true, "itest");
    expect(await isTestMode()).toBe(true);
    const c = await createCampaign({ testMode: false });
    campaignIds.push(c.id);
    const [l] = await db
      .insert(leads)
      .values({ campaignId: c.id, companyName: "Probe", domain: `probe-${Date.now()}.test`, email: "owner@probe-not-real.test", emailSubject: "Hi", emailBody: "Body", emailStatus: "READY" })
      .returning();
    expect((await sendLeadEmail(l.id)).status).toBe("sent");
    const events = await db.select().from(emailEvents).where(eq(emailEvents.leadId, l.id));
    expect(events.map((e) => e.type)).toEqual(["TEST_SEND"]);
  });

  it("with the switch OFF a TEST campaign still never sends", async () => {
    await setTestMode(false, "itest");
    expect(await isTestMode()).toBe(false);
    const c = await createCampaign({ testMode: true });
    campaignIds.push(c.id);
    const [l] = await db
      .insert(leads)
      .values({ campaignId: c.id, companyName: "Probe2", domain: `probe2-${Date.now()}.test`, email: "owner2@probe-not-real.test", emailSubject: "Hi", emailBody: "Body", emailStatus: "READY" })
      .returning();
    await sendLeadEmail(l.id);
    const events = await db.select().from(emailEvents).where(eq(emailEvents.leadId, l.id));
    expect(events.map((e) => e.type)).toEqual(["TEST_SEND"]);
    await setTestMode(true, "itest");
  });
});
