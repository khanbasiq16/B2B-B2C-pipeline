import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "../../src/db/client";
import { campaigns, emailEvents, leads } from "../../src/db/schema";
import { sendLeadEmail } from "../../src/email/send";
import { describeGenerationError } from "../../src/workers/generateWorker";
import { AIProviderError } from "../../src/ai/types";
import { cleanup, createCampaign, DB_TESTS, startApp } from "./helpers";

describe("AI provider error descriptions", () => {
  it("turns an auth error into a readable, non-retryable reason without the raw payload", () => {
    const err = new AIProviderError({
      code: "AI_PROVIDER_AUTH_ERROR",
      provider: "ANTHROPIC",
      model: "claude-x",
      providerMessage: '401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}',
      status: 401,
    });
    const d = describeGenerationError(err);
    expect(d.retryable).toBe(false);
    expect(d.reason).toMatch(/^Invalid API key \(ANTHROPIC \/ claude-x\): /);
    expect(d.reason).not.toContain("{");
  });

  it("keeps rate limits and timeouts retryable", () => {
    for (const code of ["AI_PROVIDER_RATE_LIMIT", "AI_PROVIDER_TIMEOUT"] as const) {
      const err = new AIProviderError({ code, provider: "OPENAI", model: "m", providerMessage: "x" });
      expect(describeGenerationError(err).retryable).toBe(true);
    }
  });
});

describe.runIf(DB_TESTS)("TEST / LIVE sending (real Postgres)", () => {
  let app: Awaited<ReturnType<typeof startApp>>;
  const campaignIds: string[] = [];
  const ADMIN = process.env.ADMIN_API_TOKEN!;
  const call = (method: string, path: string, body?: unknown) =>
    fetch(app.base + path, {
      method,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${ADMIN}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  beforeAll(async () => {
    app = await startApp();
  });
  afterAll(async () => {
    await cleanup(campaignIds);
    await app.close();
  });

  it("new campaigns always start in TEST mode", async () => {
    const res = await call("POST", "/api/campaigns", { name: "itest mode", industry: "Roofing", location: "Dallas", targetLeadCount: 3 });
    const { campaign } = await res.json();
    campaignIds.push(campaign.id);
    expect(campaign.testMode).toBe(true);
  });

  it("LIVE needs the exact confirmation phrase and is audited", async () => {
    const c = await createCampaign();
    campaignIds.push(c.id);
    expect((await call("POST", `/api/campaigns/${c.id}/live-mode`, {})).status).toBe(400);
    expect((await call("POST", `/api/campaigns/${c.id}/live-mode`, { confirm: "yes" })).status).toBe(400);
    const ok = await call("POST", `/api/campaigns/${c.id}/live-mode`, { confirm: "SEND REAL EMAILS" });
    expect(ok.status).toBe(200);
    const body = await ok.json();
    expect(body.campaign.testMode).toBe(false);
    expect(body.campaign.liveEnabledBy).toBe("api-token");
    // Server TEST_MODE is on in tests, so the effective mode is still TEST.
    expect(body.effectiveTestMode).toBe(true);
    const back = await (await call("POST", `/api/campaigns/${c.id}/test-mode`)).json();
    expect(back.campaign.testMode).toBe(true);
  });

  it("PATCH cannot silently switch a campaign to LIVE", async () => {
    const c = await createCampaign();
    campaignIds.push(c.id);
    await call("PATCH", `/api/campaigns/${c.id}`, { testMode: false, name: "renamed" });
    const [row] = await db.select().from(campaigns).where(eq(campaigns.id, c.id));
    expect(row.testMode).toBe(true);
  });

  it("with TEST_MODE on, a LIVE campaign's send is still simulated", async () => {
    const c = await createCampaign({ testMode: false });
    campaignIds.push(c.id);
    const [l] = await db
      .insert(leads)
      .values({ campaignId: c.id, companyName: "Probe", domain: `probe-${Date.now()}.test`, email: "owner@probe-not-real.test", emailSubject: "Hi", emailBody: "Body", emailStatus: "READY" })
      .returning();
    const outcome = await sendLeadEmail(l.id);
    expect(outcome.status).toBe("sent");
    const [after] = await db.select().from(leads).where(eq(leads.id, l.id));
    expect(after.isTestSend).toBe(true);
    const events = await db.select().from(emailEvents).where(eq(emailEvents.leadId, l.id));
    expect(events.map((e) => e.type)).toEqual(["TEST_SEND"]);
  });
});
