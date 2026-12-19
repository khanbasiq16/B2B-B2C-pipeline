import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "../../src/db/client";
import { extensionTokens } from "../../src/db/schema";
import { createExtensionToken, hashToken, revokeExtensionToken, rotateExtensionToken } from "../../src/lib/extensionTokens";
import { cleanup, createCampaign, DB_TESTS, startApp } from "./helpers";

describe.runIf(DB_TESTS)("extension token auth (real Postgres + Redis)", () => {
  let app: Awaited<ReturnType<typeof startApp>>;
  const tokenIds: string[] = [];
  const campaignIds: string[] = [];
  let token: string;
  const ADMIN = process.env.ADMIN_API_TOKEN!;

  const get = (path: string, bearer?: string) =>
    fetch(app.base + path, { headers: bearer ? { Authorization: `Bearer ${bearer}` } : {} });
  const post = (path: string, body: unknown, bearer?: string) =>
    fetch(app.base + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) },
      body: JSON.stringify(body),
    });

  beforeAll(async () => {
    app = await startApp();
    const created = await createExtensionToken({ name: "itest", expiresInDays: 1 });
    token = created.token;
    tokenIds.push(created.row.id);
  });

  afterAll(async () => {
    await cleanup(campaignIds, tokenIds);
    await app.close();
  });

  it("stores only a SHA-256 hash, never the raw token", async () => {
    const [row] = await db.select().from(extensionTokens).where(eq(extensionTokens.id, tokenIds[0]));
    expect(row.tokenHash).toBe(hashToken(token));
    expect(JSON.stringify(row)).not.toContain(token);
    expect(token.startsWith("lgx_")).toBe(true);
  });

  it("a valid token can list capture-ready campaigns", async () => {
    const c = await createCampaign({ discoveryMode: "search_capture" });
    campaignIds.push(c.id);
    const res = await get("/api/ext/campaigns", token);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.campaigns.some((x: { id: string }) => x.id === c.id)).toBe(true);
    // Minimal fields only.
    expect(Object.keys(body.campaigns[0]).sort()).toEqual(["id", "name", "status", "targetLeadCount"]);
  });

  it("can submit a capture through /api/ext/captures", async () => {
    const c = await createCampaign({ discoveryMode: "search_capture" });
    campaignIds.push(c.id);
    const html = `<body><div id="rso"><div><a href="https://itest-roofer-${Date.now()}.com/"><h3>ITest Roofer</h3></a></div></div></body>`;
    const res = await post("/api/ext/captures", { campaignId: c.id, pageUrl: "https://www.google.com/search?q=itest", html }, token);
    expect(res.status).toBe(201);
    expect((await res.json()).leadsCreated).toBe(1);
  });

  it("rejects missing, malformed and unknown tokens", async () => {
    expect((await get("/api/ext/campaigns")).status).toBe(401);
    expect((await get("/api/ext/campaigns", "not-a-token")).status).toBe(401);
    expect((await get("/api/ext/campaigns", `lgx_${"x".repeat(43)}`)).status).toBe(401);
  });

  it("rejects expired and revoked tokens", async () => {
    const expired = await createExtensionToken({ name: "itest-expired" });
    tokenIds.push(expired.row.id);
    await db.update(extensionTokens).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(extensionTokens.id, expired.row.id));
    const r1 = await get("/api/ext/campaigns", expired.token);
    expect(r1.status).toBe(401);
    expect((await r1.json()).error).toBe("extension token expired");

    const revoked = await createExtensionToken({ name: "itest-revoked" });
    tokenIds.push(revoked.row.id);
    await revokeExtensionToken(revoked.row.id);
    expect((await get("/api/ext/campaigns", revoked.token)).status).toBe(401);
  });

  it("rotation issues a new token and kills the old one", async () => {
    const t = await createExtensionToken({ name: "itest-rotate" });
    tokenIds.push(t.row.id);
    const rotated = await rotateExtensionToken(t.row.id, "itest");
    tokenIds.push(rotated!.row.id);
    expect((await get("/api/ext/whoami", t.token)).status).toBe(401);
    expect((await get("/api/ext/whoami", rotated!.token)).status).toBe(200);
  });

  it("enforces scopes", async () => {
    const captureOnly = await createExtensionToken({ name: "itest-scope", scopes: ["discovery:capture"] });
    tokenIds.push(captureOnly.row.id);
    expect((await get("/api/ext/campaigns", captureOnly.token)).status).toBe(403);
  });

  it("an extension token cannot reach admin, campaign, discovery-admin or token endpoints", async () => {
    for (const path of ["/api/campaigns", "/api/leads", "/api/admin-users", "/api/extension-tokens", "/api/discovery/providers", "/api/ai/providers", "/api/smtp/status"]) {
      expect((await get(path, token)).status, path).toBe(401);
    }
    expect((await post("/api/discovery/captures", {}, token)).status).toBe(401);
    expect((await post("/api/campaigns/x/live-mode", { confirm: "SEND REAL EMAILS" }, token)).status).toBe(401);
    expect((await post("/api/extension-tokens", { name: "escalate" }, token)).status).toBe(401);
  });

  it("the master token still works for admin routes but is refused by extension routes", async () => {
    expect((await get("/api/campaigns", ADMIN)).status).toBe(200);
    expect((await get("/api/ext/campaigns", ADMIN)).status).toBe(401);
  });

  it("admins manage tokens; the raw token is returned once and never listed", async () => {
    const res = await post("/api/extension-tokens", { name: "itest-admin", expiresInDays: 7 }, ADMIN);
    expect(res.status).toBe(201);
    const { token: raw, record } = await res.json();
    tokenIds.push(record.id);
    expect(raw.startsWith("lgx_")).toBe(true);
    const list = await (await get("/api/extension-tokens", ADMIN)).json();
    expect(JSON.stringify(list)).not.toContain(raw);
    expect(JSON.stringify(list)).not.toContain("tokenHash");
  });

  it("rate-limits extension reads per token", async () => {
    const t = await createExtensionToken({ name: "itest-rate" });
    tokenIds.push(t.row.id);
    // Limit is 5/min in tests; 12 requests guarantee 429s even across a window boundary.
    const statuses = [];
    for (let i = 0; i < 12; i++) statuses.push((await get("/api/ext/whoami", t.token)).status);
    expect(statuses.filter((s) => s === 429).length).toBeGreaterThanOrEqual(2);
  });
});
