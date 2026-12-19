import { createHash, randomBytes } from "crypto";
import { and, desc, eq, isNull } from "drizzle-orm";
import { db } from "../db/client";
import { extensionTokens } from "../db/schema";

/**
 * Chrome-extension tokens. They are NOT the master ADMIN_API_TOKEN: each one
 * carries explicit scopes, an expiry, and can be revoked or rotated. Only the
 * SHA-256 hash is stored (tokens are 256-bit random values, so a fast hash is
 * sufficient); the raw token is returned exactly once, at creation.
 */

export const EXTENSION_TOKEN_PREFIX = "lgx_";
export const EXTENSION_SCOPES = ["discovery:capture", "discovery:campaigns:read"] as const;
export type ExtensionScope = (typeof EXTENSION_SCOPES)[number];

export const DEFAULT_TOKEN_DAYS = 90;
export const MAX_TOKEN_DAYS = 365;

export type ExtensionTokenRow = typeof extensionTokens.$inferSelect;

export function hashToken(raw: string): string {
  return createHash("sha256").update(raw, "utf8").digest("hex");
}

export function generateRawToken(): string {
  return `${EXTENSION_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
}

export function looksLikeExtensionToken(raw: string | undefined | null): raw is string {
  return typeof raw === "string" && raw.startsWith(EXTENSION_TOKEN_PREFIX) && raw.length >= 40 && raw.length <= 100;
}

/** Fields safe to return to the dashboard — never the hash. */
export function publicToken(row: ExtensionTokenRow) {
  const now = Date.now();
  return {
    id: row.id,
    name: row.name,
    tokenPrefix: row.tokenPrefix,
    scopes: row.scopes,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    lastUsedAt: row.lastUsedAt,
    revokedAt: row.revokedAt,
    replacedById: row.replacedById,
    status: row.revokedAt ? "REVOKED" : row.expiresAt.getTime() <= now ? "EXPIRED" : "ACTIVE",
  };
}

export async function createExtensionToken(input: {
  name: string;
  expiresInDays?: number;
  createdBy?: string | null;
  scopes?: ExtensionScope[];
}): Promise<{ token: string; row: ExtensionTokenRow }> {
  const days = Math.min(Math.max(Math.floor(input.expiresInDays ?? DEFAULT_TOKEN_DAYS), 1), MAX_TOKEN_DAYS);
  const token = generateRawToken();
  const [row] = await db
    .insert(extensionTokens)
    .values({
      name: input.name,
      tokenHash: hashToken(token),
      tokenPrefix: token.slice(0, EXTENSION_TOKEN_PREFIX.length + 6),
      scopes: input.scopes ?? [...EXTENSION_SCOPES],
      createdBy: input.createdBy ?? null,
      expiresAt: new Date(Date.now() + days * 24 * 60 * 60 * 1000),
    })
    .returning();
  return { token, row };
}

export type VerifyResult =
  | { ok: true; row: ExtensionTokenRow }
  | { ok: false; reason: "unknown" | "revoked" | "expired" };

export async function verifyExtensionToken(raw: string): Promise<VerifyResult> {
  const [row] = await db.select().from(extensionTokens).where(eq(extensionTokens.tokenHash, hashToken(raw))).limit(1);
  if (!row) return { ok: false, reason: "unknown" };
  if (row.revokedAt) return { ok: false, reason: "revoked" };
  if (row.expiresAt.getTime() <= Date.now()) return { ok: false, reason: "expired" };
  return { ok: true, row };
}

export async function touchExtensionToken(row: ExtensionTokenRow) {
  // At most one write per minute per token.
  if (row.lastUsedAt && Date.now() - row.lastUsedAt.getTime() < 60_000) return;
  await db.update(extensionTokens).set({ lastUsedAt: new Date() }).where(eq(extensionTokens.id, row.id));
}

export async function revokeExtensionToken(id: string): Promise<ExtensionTokenRow | null> {
  const [row] = await db
    .update(extensionTokens)
    .set({ revokedAt: new Date() })
    .where(and(eq(extensionTokens.id, id), isNull(extensionTokens.revokedAt)))
    .returning();
  if (row) return row;
  const [existing] = await db.select().from(extensionTokens).where(eq(extensionTokens.id, id));
  return existing ?? null;
}

/** Issues a replacement with the same name and scopes, then revokes the old token. */
export async function rotateExtensionToken(id: string, rotatedBy: string | null, expiresInDays?: number) {
  return db.transaction(async (tx) => {
    const [old] = await tx.select().from(extensionTokens).where(eq(extensionTokens.id, id)).for("update");
    if (!old) return null;
    if (old.revokedAt) throw new Error("token is already revoked");
    const days = Math.min(Math.max(Math.floor(expiresInDays ?? DEFAULT_TOKEN_DAYS), 1), MAX_TOKEN_DAYS);
    const token = generateRawToken();
    const [row] = await tx
      .insert(extensionTokens)
      .values({
        name: old.name,
        tokenHash: hashToken(token),
        tokenPrefix: token.slice(0, EXTENSION_TOKEN_PREFIX.length + 6),
        scopes: old.scopes,
        createdBy: rotatedBy,
        expiresAt: new Date(Date.now() + days * 24 * 60 * 60 * 1000),
      })
      .returning();
    await tx.update(extensionTokens).set({ revokedAt: new Date(), replacedById: row.id }).where(eq(extensionTokens.id, old.id));
    return { token, row };
  });
}

export async function listExtensionTokens() {
  const rows = await db.select().from(extensionTokens).orderBy(desc(extensionTokens.createdAt)).limit(200);
  return rows.map(publicToken);
}
