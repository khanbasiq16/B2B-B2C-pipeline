import "dotenv/config";
import { logger } from "./lib/logger";
import { createScrapeWorker, createPollScrapeWorker } from "./workers/scrapeWorker";
import { createIngestWorker } from "./workers/ingestWorker";
import { createQualifyWorker } from "./workers/qualifyWorker";
import { createGenerateWorker } from "./workers/generateWorker";
import { createSendWorker } from "./workers/sendWorker";
import { createWebsiteCrawlWorker } from "./workers/websiteCrawlWorker";
import { createOutreachWorker } from "./workers/outreachWorker";
import { WhatsAppRuntime } from "./modules/whatsapp/runtime";
import { setupRetentionSchedule } from "./workers/retentionWorker";
import { createDiscoveryWorkers } from "./workers/discoveryWorkers";
import { recoverDiscoveryJobs } from "./modules/leadDatabase/jobs";
import { closeBrowser } from "./modules/discovery/crawler/browser";
import { resumeAllInFlightCampaigns } from "./queues/orchestrator";
import { env } from "./lib/env";
import { formatSmtpError, getSmtpConfigErrors, getSmtpProvider } from "./email/providers/smtp";

const log = logger.child({ module: "worker:main" });

async function main() {
  await verifySmtpOnStartup();

  const workers: { close: () => Promise<void> }[] = [
    createScrapeWorker(),
    createPollScrapeWorker(),
    createIngestWorker(),
    createQualifyWorker(),
    createGenerateWorker(),
    createSendWorker(),
    createWebsiteCrawlWorker(),
    createOutreachWorker(),
  ];

  workers.push(...(await createDiscoveryWorkers()));

  const retentionWorker = await setupRetentionSchedule();
  if (retentionWorker) workers.push(retentionWorker);

  // WhatsApp sessions + per-account send queues (optional; nothing connects until a user presses Connect).
  let whatsapp: WhatsAppRuntime | null = null;
  if (env.WHATSAPP_ENABLED) {
    whatsapp = new WhatsAppRuntime();
    await whatsapp.start().catch((err) => log.error({ err: (err as Error).message }, "WhatsApp runtime failed to start"));
  }

  log.info({ count: workers.length, envTestModeDefault: env.TEST_MODE }, "workers started");

  // Crash-resume: pick up any campaign that was mid-flight when this
  // process last stopped, without any manual intervention.
  await resumeAllInFlightCampaigns();
  await recoverDiscoveryJobs();

  // Graceful shutdown: workers finish their current job (BullMQ close waits),
  // then the shared browser is closed. Unfinished work stays in Redis/Postgres
  // and is resumed on the next start.
  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    log.info("shutting down workers...");
    await Promise.all(workers.map((w) => w.close()));
    await whatsapp?.close().catch(() => undefined);
    await closeBrowser();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

async function verifySmtpOnStartup() {
  if (env.EMAIL_PROVIDER !== "smtp") {
    log.warn({ emailProvider: env.EMAIL_PROVIDER }, "EMAIL_PROVIDER is not smtp; production email sends require SMTP");
    return;
  }

  const errors = getSmtpConfigErrors();
  if (errors.length > 0) {
    log.error({ errors }, "SMTP configuration incomplete; real email sends will fail");
    return;
  }

  try {
    await getSmtpProvider().verify();
    log.info({ host: env.SMTP_HOST, port: env.SMTP_PORT, secure: env.SMTP_SECURE }, "SMTP connection verified");
  } catch (err) {
    log.error(
      { error: formatSmtpError(err), host: env.SMTP_HOST, port: env.SMTP_PORT, secure: env.SMTP_SECURE },
      "SMTP connection/authentication verification failed"
    );
  }
}

main().catch((err) => {
  log.error({ err }, "worker fatal error");
  process.exit(1);
});
