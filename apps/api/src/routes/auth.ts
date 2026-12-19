import { Router } from "express";
import { env } from "../lib/env";
import { adminExists, checkCredentials } from "../lib/adminUsers";

export const authRouter = Router();

authRouter.post("/login", async (req, res, next) => {
  try {
    const { username, password } = req.body ?? {};
    if (typeof username === "string" && typeof password === "string" && (await checkCredentials(username, password))) {
      (req as any).session.user = username;
      return res.json({ ok: true });
    }
    return res.status(401).json({ error: "invalid credentials" });
  } catch (err) {
    next(err);
  }
});

authRouter.post("/logout", (req, res) => {
  (req as any).session = null;
  res.json({ ok: true });
});

authRouter.get("/me", async (req, res, next) => {
  try {
    const user = (req as any).session?.user;
    if (typeof user !== "string" || !(await adminExists(user))) {
      return res.status(401).json({ error: "unauthorized" });
    }
    // displayName for the env admin is the configured sender name (already
    // public — it goes out on every outreach email). Never expose credentials.
    const displayName = user === env.ADMIN_USERNAME ? env.SENDER_NAME || env.EMAIL_FROM_NAME || user : user;
    res.json({ user, displayName, role: "Admin" });
  } catch (err) {
    next(err);
  }
});
