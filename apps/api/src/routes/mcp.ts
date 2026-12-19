import { Router } from "express";
import { and, eq } from "drizzle-orm";
import { db } from "../db/client";
import { mcpServers, mcpTools } from "../db/schema";
import { encryptSecret, isEncryptionConfigured } from "../ai/crypto";
import { AI_FEATURES } from "../ai/types";
import { callMcpTool, discoverMcpServer } from "../mcp/client";
import { logger } from "../lib/logger";

const log = logger.child({ module: "routes:mcp" });
export const mcpRouter = Router();

type ServerRow = typeof mcpServers.$inferSelect;

const TRANSPORTS = ["HTTP", "STREAMABLE_HTTP", "SSE", "STDIO"] as const;
const APPROVAL_MODES = ["AUTO", "REQUIRE_APPROVAL", "DISABLED"] as const;

/**
 * Tools whose names suggest they change state or send things. They default to
 * REQUIRE_APPROVAL so a freshly connected server can never silently email
 * people or delete data on the model's initiative.
 */
const SENSITIVE_TOOL_PATTERN =
  /(send|email|delete|remove|drop|write|update|modify|create|post|pay|charge|execute|run)/i;

/** Never returns auth headers or env values — only whether they are set. */
function toPublicServer(row: ServerRow, toolCount?: number) {
  return {
    id: row.id,
    name: row.name,
    transport: row.transport,
    url: row.url,
    command: row.command,
    args: row.args ?? [],
    authConfigured: Boolean(row.authEncrypted),
    envConfigured: Boolean(row.envEncrypted),
    enabled: row.enabled,
    status: row.status,
    lastConnectedAt: row.lastConnectedAt,
    lastError: row.lastError,
    toolCount: toolCount ?? row.toolCount,
    resourceCount: row.resourceCount,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function guardEncryption(res: import("express").Response): boolean {
  if (isEncryptionConfigured()) return true;
  res.status(500).json({
    error: "AI_CONFIG_ENCRYPTION_KEY is not set on the server. MCP credentials cannot be stored.",
  });
  return false;
}

mcpRouter.get("/servers", async (_req, res) => {
  const [servers, tools] = await Promise.all([
    db.select().from(mcpServers),
    db.select({ id: mcpTools.id, serverId: mcpTools.serverId, enabled: mcpTools.enabled }).from(mcpTools),
  ]);

  const counts = new Map<string, number>();
  for (const t of tools) counts.set(t.serverId, (counts.get(t.serverId) ?? 0) + 1);

  res.json({
    servers: servers.map((s) => toPublicServer(s, counts.get(s.id) ?? 0)),
    enabledToolCount: tools.filter((t) => t.enabled).length,
    features: AI_FEATURES,
  });
});

mcpRouter.post("/servers", async (req, res) => {
  if (!guardEncryption(res)) return;

  const name = String(req.body?.name ?? "").trim();
  const transport = String(req.body?.transport ?? "");
  const url = typeof req.body?.url === "string" ? req.body.url.trim() : "";
  const command = typeof req.body?.command === "string" ? req.body.command.trim() : "";
  const args = Array.isArray(req.body?.args)
    ? req.body.args.filter((a: unknown): a is string => typeof a === "string")
    : [];

  if (!name) return res.status(400).json({ error: "A server name is required" });
  if (!TRANSPORTS.includes(transport as (typeof TRANSPORTS)[number])) {
    return res.status(400).json({ error: `Unsupported transport: ${transport}` });
  }
  if (transport === "STDIO" ? !command : !url) {
    return res
      .status(400)
      .json({ error: transport === "STDIO" ? "A command is required" : "A URL is required" });
  }

  // Headers and env may carry bearer tokens, so both are encrypted at rest.
  const headers = req.body?.headers && typeof req.body.headers === "object" ? req.body.headers : null;
  const envVars = req.body?.env && typeof req.body.env === "object" ? req.body.env : null;

  const values = {
    name,
    transport: transport as (typeof TRANSPORTS)[number],
    url: url || null,
    command: command || null,
    args: args.length > 0 ? args : null,
    ...(headers ? { authEncrypted: encryptSecret(JSON.stringify(headers)) } : {}),
    ...(envVars ? { envEncrypted: encryptSecret(JSON.stringify(envVars)) } : {}),
    updatedAt: new Date(),
  };

  const [existing] = await db.select().from(mcpServers).where(eq(mcpServers.name, name));
  if (existing) {
    const [updated] = await db
      .update(mcpServers)
      .set({ ...values, status: "NOT_TESTED", lastError: null })
      .where(eq(mcpServers.id, existing.id))
      .returning();
    return res.json({ server: toPublicServer(updated) });
  }

  const [created] = await db.insert(mcpServers).values(values).returning();
  log.info({ name, transport }, "MCP server added");
  res.status(201).json({ server: toPublicServer(created) });
});

mcpRouter.patch("/servers/:id", async (req, res) => {
  const [row] = await db.select().from(mcpServers).where(eq(mcpServers.id, req.params.id));
  if (!row) return res.status(404).json({ error: "not found" });

  const [updated] = await db
    .update(mcpServers)
    .set({ enabled: Boolean(req.body?.enabled), updatedAt: new Date() })
    .where(eq(mcpServers.id, row.id))
    .returning();
  res.json({ server: toPublicServer(updated) });
});

mcpRouter.delete("/servers/:id", async (req, res) => {
  const [row] = await db.select().from(mcpServers).where(eq(mcpServers.id, req.params.id));
  if (!row) return res.status(404).json({ error: "not found" });
  await db.delete(mcpServers).where(eq(mcpServers.id, row.id));
  res.status(204).send();
});

/**
 * POST /api/mcp/servers/:id/test — connects for real and records what the
 * server actually exposes. New tools land disabled; sensitive-looking names
 * additionally default to REQUIRE_APPROVAL.
 */
mcpRouter.post("/servers/:id/test", async (req, res) => {
  const [row] = await db.select().from(mcpServers).where(eq(mcpServers.id, req.params.id));
  if (!row) return res.status(404).json({ error: "not found" });

  log.info({ tag: "[MCP TEST]", server: row.name, transport: row.transport }, "connecting");
  const result = await discoverMcpServer(row);

  await db
    .update(mcpServers)
    .set({
      status: result.ok ? "CONNECTED" : "ERROR",
      lastConnectedAt: result.ok ? new Date() : row.lastConnectedAt,
      lastError: result.ok ? null : (result.error ?? "Connection failed"),
      toolCount: result.tools.length,
      resourceCount: result.resourceCount,
      updatedAt: new Date(),
    })
    .where(eq(mcpServers.id, row.id));

  if (result.ok) {
    for (const tool of result.tools) {
      await db
        .insert(mcpTools)
        .values({
          serverId: row.id,
          toolName: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema,
          enabled: false,
          approvalMode: SENSITIVE_TOOL_PATTERN.test(tool.name) ? "REQUIRE_APPROVAL" : "AUTO",
        })
        .onConflictDoUpdate({
          target: [mcpTools.serverId, mcpTools.toolName],
          // Refresh the description/schema but keep the admin's decisions.
          set: {
            description: tool.description,
            inputSchema: tool.inputSchema,
            updatedAt: new Date(),
          },
        });
    }
  }

  log.info(
    { tag: "[MCP TEST]", server: row.name, ok: result.ok, tools: result.tools.length },
    result.ok ? "discovery complete" : "discovery failed"
  );

  res.json({
    ok: result.ok,
    serverName: result.serverName,
    toolCount: result.tools.length,
    resourceCount: result.resourceCount,
    promptCount: result.promptCount,
    latencyMs: result.latencyMs,
    error: result.error ?? null,
  });
});

mcpRouter.get("/servers/:id/tools", async (req, res) => {
  const rows = await db.select().from(mcpTools).where(eq(mcpTools.serverId, req.params.id));
  res.json({
    tools: rows.map((t) => ({
      id: t.id,
      serverId: t.serverId,
      toolName: t.toolName,
      description: t.description,
      inputSchema: t.inputSchema,
      enabled: t.enabled,
      approvalMode: t.approvalMode,
      allowedFeatures: t.allowedFeatures ?? [],
      sensitive: SENSITIVE_TOOL_PATTERN.test(t.toolName),
    })),
  });
});

/** PATCH /api/mcp/tools/:id — enable, set approval mode, scope to features. */
mcpRouter.patch("/tools/:id", async (req, res) => {
  const [row] = await db.select().from(mcpTools).where(eq(mcpTools.id, req.params.id));
  if (!row) return res.status(404).json({ error: "not found" });

  const approvalMode = req.body?.approvalMode;
  if (approvalMode !== undefined && !APPROVAL_MODES.includes(approvalMode)) {
    return res.status(400).json({ error: `Unknown approval mode: ${approvalMode}` });
  }
  const allowedFeatures = Array.isArray(req.body?.allowedFeatures)
    ? req.body.allowedFeatures.filter((f: unknown): f is string => typeof f === "string" && AI_FEATURES.includes(f as never))
    : undefined;

  const [updated] = await db
    .update(mcpTools)
    .set({
      ...(req.body?.enabled !== undefined ? { enabled: Boolean(req.body.enabled) } : {}),
      ...(approvalMode !== undefined ? { approvalMode } : {}),
      ...(allowedFeatures !== undefined ? { allowedFeatures } : {}),
      updatedAt: new Date(),
    })
    .where(eq(mcpTools.id, row.id))
    .returning();

  res.json({ tool: updated });
});

/** Bulk enable/disable every tool on a server. */
mcpRouter.post("/servers/:id/tools/bulk", async (req, res) => {
  const enabled = Boolean(req.body?.enabled);
  await db
    .update(mcpTools)
    .set({ enabled, updatedAt: new Date() })
    .where(eq(mcpTools.serverId, req.params.id));
  res.json({ ok: true });
});

/**
 * POST /api/mcp/tools/:id/invoke — manual invocation for verifying a tool.
 * Refuses anything the admin has not enabled.
 */
mcpRouter.post("/tools/:id/invoke", async (req, res) => {
  const [tool] = await db.select().from(mcpTools).where(eq(mcpTools.id, req.params.id));
  if (!tool) return res.status(404).json({ error: "not found" });
  if (!tool.enabled || tool.approvalMode === "DISABLED") {
    return res.status(403).json({ error: `"${tool.toolName}" is not enabled` });
  }

  const [server] = await db
    .select()
    .from(mcpServers)
    .where(and(eq(mcpServers.id, tool.serverId), eq(mcpServers.enabled, true)));
  if (!server) return res.status(400).json({ error: "the tool's server is disabled or missing" });

  const args = req.body?.arguments && typeof req.body.arguments === "object" ? req.body.arguments : {};
  const result = await callMcpTool(server, tool.toolName, args as Record<string, unknown>);
  res.json(result);
});
