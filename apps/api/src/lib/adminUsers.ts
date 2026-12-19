import { eq } from "drizzle-orm";
import { db } from "../db/client";
import { adminUsers } from "../db/schema";
import { env } from "./env";
import { verifyPassword } from "./password";

export function isEnvAdmin(username: string): boolean {
  return username === env.ADMIN_USERNAME;
}

export async function findAdminUser(username: string) {
  const [row] = await db.select().from(adminUsers).where(eq(adminUsers.username, username)).limit(1);
  return row ?? null;
}

/** True when the username belongs to the env admin or a registered admin. */
export async function adminExists(username: string): Promise<boolean> {
  if (isEnvAdmin(username)) return true;
  return (await findAdminUser(username)) !== null;
}

export async function checkCredentials(username: string, password: string): Promise<boolean> {
  if (isEnvAdmin(username)) return password === env.ADMIN_PASSWORD;
  const row = await findAdminUser(username);
  return row ? verifyPassword(password, row.passwordHash) : false;
}
