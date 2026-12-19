import { Router } from "express";
import { env } from "../lib/env";
import { logger } from "../lib/logger";
import { formatSmtpError, getSmtpProvider, getSmtpStatus } from "../email/providers/smtp";
import type { OutboundEmail } from "../email/providers/types";

const log = logger.child({ module: "routes:smtp" });
export const smtpRouter = Router();

smtpRouter.get("/status", async (_req, res) => {
  const force = _req.query.force === "true" || _req.query.force === "1";
  const status = await getSmtpStatus(force);
  res.json({ smtp: status });
});

smtpRouter.post("/test", async (req, res) => {
  const recipient = String(req.body?.recipient ?? "").trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) {
    return res.status(400).json({ error: "valid recipient email is required" });
  }

  const message: OutboundEmail = {
    to: recipient,
    fromName: env.EMAIL_FROM_NAME,
    fromAddress: env.EMAIL_FROM_ADDRESS,
    replyTo: env.EMAIL_REPLY_TO || undefined,
    subject: "SMTP test email",
    text: "This is a test email from your B2B Lead Gen Pipeline SMTP configuration.",
    html: "<p>This is a test email from your B2B Lead Gen Pipeline SMTP configuration.</p>",
  };

  try {
    const provider = getSmtpProvider();
    const result = await provider.send(message);
    log.info(
      {
        recipient,
        providerMessageId: result.providerMessageId,
        accepted: result.accepted,
        rejected: result.rejected,
        response: result.response,
      },
      "SMTP test email sent"
    );
    res.json({
      ok: true,
      providerMessageId: result.providerMessageId,
      accepted: result.accepted,
      rejected: result.rejected,
      response: result.response,
    });
  } catch (err) {
    const error = formatSmtpError(err);
    log.error({ recipient, error }, "SMTP test email failed");
    res.status(400).json({ error });
  }
});
