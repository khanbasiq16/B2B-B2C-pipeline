import express from "express";
import cors from "cors";
import cookieSession from "cookie-session";
import { env } from "./lib/env";
import { logger } from "./lib/logger";
import { requireAuth } from "./middleware/auth";
import { authRouter } from "./routes/auth";
import { campaignsRouter } from "./routes/campaigns";
import { leadsRouter } from "./routes/leads";
import { csvRouter } from "./routes/csv";
import { publicRouter } from "./routes/public";
import { smtpRouter } from "./routes/smtp";
import { statsRouter } from "./routes/stats";
import { scrapersRouter } from "./routes/scrapers";
import { aiRouter } from "./routes/ai";
import { mcpRouter } from "./routes/mcp";
import { localRouter } from "./routes/local";
import { outreachProfileRouter } from "./routes/outreachProfile";
import { adminUsersRouter } from "./routes/adminUsers";
import { discoveryRouter } from "./routes/discovery";
import { extensionRouter } from "./routes/extension";
import { extensionTokensRouter } from "./routes/extensionTokens";
import { leadDatabaseRouter } from "./routes/leadDatabase";
import { settingsRouter } from "./routes/settings";
import { whatsappRouter, whatsappWebhookRouter } from "./routes/whatsapp";
import { outreachRouter } from "./routes/outreach";
import { isTestMode } from "./lib/sendingMode";

const log = logger.child({ module: "server" });

// Search captures (full Google result pages) parse their own larger body
// inside their routers; everything else keeps the 2mb limit.
// The WhatsApp Cloud API webhook needs the raw body to verify its signature.
const LARGE_BODY_PATHS = new Set(["/api/discovery/captures", "/api/ext/captures", "/webhooks/whatsapp"]);

export function createApp() {
  const app = express();

  app.use(cors({ origin: true, credentials: true }));
  const jsonParser = express.json({ limit: "2mb" });
  app.use((req, res, next) => (LARGE_BODY_PATHS.has(req.path) ? next() : jsonParser(req, res, next)));
  app.use(
    cookieSession({
      name: "leadgen_session",
      keys: [env.SESSION_SECRET],
      maxAge: 7 * 24 * 60 * 60 * 1000,
      httpOnly: true,
      sameSite: "lax",
    })
  );

  app.get("/health", async (_req, res) => {
    const testMode = await isTestMode();
    res.json({ ok: true, testMode, emailProvider: testMode ? "test-mode (no sends)" : env.EMAIL_PROVIDER });
  });

  // Public routes (no auth): login, unsubscribe link, inbound provider webhooks.
  app.use("/auth", authRouter);
  app.use("/", publicRouter);

  // Chrome extension: scoped extension tokens only (see middleware/extensionAuth).
  app.use("/api/ext", extensionRouter);

  // WhatsApp Cloud API webhook: public, every POST is HMAC-verified with the account's app secret.
  app.use("/webhooks/whatsapp", whatsappWebhookRouter);

  // Everything else requires the admin session (or the master bearer token).
  app.use("/api/campaigns/:id/outreach", requireAuth, outreachRouter);
  app.use("/api/campaigns", requireAuth, campaignsRouter);
  app.use("/api/whatsapp", requireAuth, whatsappRouter);
  app.use("/api/leads", requireAuth, leadsRouter);
  app.use("/api/smtp", requireAuth, smtpRouter);
  app.use("/api/scrapers", requireAuth, scrapersRouter);
  app.use("/api/stats", requireAuth, statsRouter);
  app.use("/api/ai", requireAuth, aiRouter);
  app.use("/api/mcp", requireAuth, mcpRouter);
  app.use("/api/local", requireAuth, localRouter);
  app.use("/api/outreach-profile", requireAuth, outreachProfileRouter);
  app.use("/api/admin-users", requireAuth, adminUsersRouter);
  app.use("/api/extension-tokens", requireAuth, extensionTokensRouter);
  app.use("/api/discovery", requireAuth, discoveryRouter);
  app.use("/api/lead-database", requireAuth, leadDatabaseRouter);
  app.use("/api/settings", requireAuth, settingsRouter);
  app.use("/api", requireAuth, csvRouter);

  app.use((err: Error & { status?: number; statusCode?: number; expose?: boolean }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const status = err.statusCode ?? err.status ?? 500;
    // Body-parser errors (413, 400) are client errors, not crashes.
    if (status >= 500) log.error({ err }, "unhandled error");
    else log.warn({ status, message: err.message }, "request rejected");
    res.status(status).json({
      error: status >= 500 ? "internal server error" : err.message || "bad request",
    });
  });

  return app;
}
