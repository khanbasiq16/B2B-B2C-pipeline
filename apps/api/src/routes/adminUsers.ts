import { Router } from "express";
import { asc, eq } from "drizzle-orm";
import { db } from "../db/client";
import { adminUsers } from "../db/schema";
import { env } from "../lib/env";
import { findAdminUser, isEnvAdmin } from "../lib/adminUsers";
import { hashPassword } from "../lib/password";

export const adminUsersRouter = Router();

const USERNAME_RE = /^[a-zA-Z0-9._@-]{3,64}$/;
const MIN_PASSWORD = 8;

const publicColumns = {
  id: adminUsers.id,
  username: adminUsers.username,
  createdBy: adminUsers.createdBy,
  createdAt: adminUsers.createdAt,
};

adminUsersRouter.get("/", async (req, res, next) => {
  try {
    const rows = await db.select(publicColumns).from(adminUsers).orderBy(asc(adminUsers.createdAt));
    res.json({
      envAdmin: env.ADMIN_USERNAME,
      currentUser: (req as any).session?.user ?? null,
      users: rows,
    });
  } catch (err) {
    next(err);
  }
});

adminUsersRouter.post("/", async (req, res, next) => {
  try {
    const username = typeof req.body?.username === "string" ? req.body.username.trim() : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    if (!USERNAME_RE.test(username)) {
      return res.status(400).json({ error: "Username must be 3-64 characters: letters, numbers, . _ @ -" });
    }
    if (password.length < MIN_PASSWORD) {
      return res.status(400).json({ error: `Password must be at least ${MIN_PASSWORD} characters` });
    }
    if (isEnvAdmin(username) || (await findAdminUser(username))) {
      return res.status(409).json({ error: "An admin with this username already exists" });
    }
    const [row] = await db
      .insert(adminUsers)
      .values({
        username,
        passwordHash: await hashPassword(password),
        createdBy: (req as any).session?.user ?? "api-token",
      })
      .returning(publicColumns);
    res.status(201).json(row);
  } catch (err) {
    next(err);
  }
});

adminUsersRouter.delete("/:id", async (req, res, next) => {
  try {
    const [row] = await db.select().from(adminUsers).where(eq(adminUsers.id, req.params.id)).limit(1);
    if (!row) return res.status(404).json({ error: "Admin not found" });
    if (row.username === (req as any).session?.user) {
      return res.status(400).json({ error: "You cannot delete your own account" });
    }
    await db.delete(adminUsers).where(eq(adminUsers.id, row.id));
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});
