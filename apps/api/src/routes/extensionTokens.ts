import { Router } from "express";
import { z } from "zod";
import {
  createExtensionToken,
  listExtensionTokens,
  MAX_TOKEN_DAYS,
  publicToken,
  revokeExtensionToken,
  rotateExtensionToken,
} from "../lib/extensionTokens";
import { logger } from "../lib/logger";

const log = logger.child({ module: "routes:extensionTokens" });

/** Admin-only management of Chrome-extension tokens (mounted behind requireAuth). */
export const extensionTokensRouter = Router();

const createSchema = z.object({
  name: z.string().trim().min(1).max(100),
  expiresInDays: z.number().int().min(1).max(MAX_TOKEN_DAYS).optional(),
});

function actor(req: any): string {
  return req.session?.user ?? "api-token";
}

extensionTokensRouter.get("/", async (_req, res, next) => {
  try {
    res.json({ tokens: await listExtensionTokens() });
  } catch (err) {
    next(err);
  }
});

extensionTokensRouter.post("/", async (req, res, next) => {
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid input", details: parsed.error.flatten() });
  try {
    const { token, row } = await createExtensionToken({ ...parsed.data, createdBy: actor(req) });
    log.info({ tokenId: row.id, name: row.name, by: actor(req) }, "extension token created");
    // The raw token is returned once and never stored.
    res.status(201).json({ token, record: publicToken(row) });
  } catch (err) {
    next(err);
  }
});

extensionTokensRouter.post("/:id/revoke", async (req, res, next) => {
  try {
    const row = await revokeExtensionToken(req.params.id);
    if (!row) return res.status(404).json({ error: "token not found" });
    log.info({ tokenId: row.id, by: actor(req) }, "extension token revoked");
    res.json({ record: publicToken(row) });
  } catch (err) {
    next(err);
  }
});

extensionTokensRouter.post("/:id/rotate", async (req, res, next) => {
  const days = typeof req.body?.expiresInDays === "number" ? req.body.expiresInDays : undefined;
  try {
    const result = await rotateExtensionToken(req.params.id, actor(req), days);
    if (!result) return res.status(404).json({ error: "token not found" });
    log.info({ oldTokenId: req.params.id, newTokenId: result.row.id, by: actor(req) }, "extension token rotated");
    res.status(201).json({ token: result.token, record: publicToken(result.row) });
  } catch (err) {
    if ((err as Error).message === "token is already revoked") return res.status(409).json({ error: "token is already revoked" });
    next(err);
  }
});
