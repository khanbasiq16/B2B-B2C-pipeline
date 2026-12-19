import type { NextFunction, Request, Response } from "express";
import { logger } from "../lib/logger";
import {
  looksLikeExtensionToken,
  touchExtensionToken,
  verifyExtensionToken,
  type ExtensionScope,
  type ExtensionTokenRow,
} from "../lib/extensionTokens";

const log = logger.child({ module: "auth:extension" });

export interface ExtensionRequest extends Request {
  extensionToken?: Pick<ExtensionTokenRow, "id" | "name" | "scopes" | "expiresAt">;
}

function bearer(req: Request): string | null {
  const h = req.headers.authorization;
  if (!h || !h.startsWith("Bearer ")) return null;
  return h.slice(7).trim();
}

/**
 * Accepts ONLY extension tokens and only for the given scope. The master
 * ADMIN_API_TOKEN and dashboard sessions are not accepted here, and extension
 * tokens are not accepted by requireAuth — so an extension token can never
 * reach admin, campaign-management or sending endpoints.
 */
export function requireExtensionScope(scope: ExtensionScope) {
  return async (req: ExtensionRequest, res: Response, next: NextFunction) => {
    const raw = bearer(req);
    if (!looksLikeExtensionToken(raw)) {
      return res.status(401).json({ error: "extension token required" });
    }
    try {
      const result = await verifyExtensionToken(raw);
      if (!result.ok) {
        // The reason is logged with the token id only when known; never the token.
        log.warn({ reason: result.reason, path: req.path }, "extension token rejected");
        return res.status(401).json({ error: result.reason === "unknown" ? "invalid extension token" : `extension token ${result.reason}` });
      }
      if (!result.row.scopes.includes(scope)) {
        log.warn({ tokenId: result.row.id, scope }, "extension token missing scope");
        return res.status(403).json({ error: `token lacks scope ${scope}` });
      }
      req.extensionToken = { id: result.row.id, name: result.row.name, scopes: result.row.scopes, expiresAt: result.row.expiresAt };
      touchExtensionToken(result.row).catch((err) => log.warn({ err: (err as Error).message }, "could not update lastUsedAt"));
      next();
    } catch (err) {
      next(err);
    }
  };
}
