import type { Request, Response, NextFunction } from "express";
import { timingSafeEqual } from "crypto";
import { env } from "../lib/env";
import { adminExists } from "../lib/adminUsers";

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/** True only for the master server-to-server token (constant-time comparison). */
export function isAdminApiToken(authHeader: string | undefined): boolean {
  if (!authHeader || !env.ADMIN_API_TOKEN || !authHeader.startsWith("Bearer ")) return false;
  return safeEqual(authHeader.slice(7).trim(), env.ADMIN_API_TOKEN);
}

// Either a signed session cookie (browser dashboard, set by POST /auth/login)
// or the master bearer token (server-to-server / curl). Session users are the
// env-configured admin or any admin registered from the dashboard; a deleted
// admin loses access at once. Chrome-extension tokens are deliberately NOT
// accepted here — they only work on /api/ext routes (middleware/extensionAuth).
export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  if (isAdminApiToken(req.headers.authorization)) {
    return next();
  }
  const user = (req as any).session?.user;
  try {
    if (typeof user === "string" && (await adminExists(user))) {
      return next();
    }
  } catch (err) {
    return next(err);
  }
  return res.status(401).json({ error: "unauthorized" });
}
