import { Worker, type Job } from "bullmq";
import { eq } from "drizzle-orm";
import { db } from "../../db/client";
import { whatsappAccounts } from "../../db/schema";
import { env } from "../../lib/env";
import { logger } from "../../lib/logger";
import { createRedisConnection, redis } from "../../lib/redis";
import { maybeAdvanceCampaign } from "../../queues/orchestrator";
import { outreachMessages } from "../../db/schema";
import { lockKey } from "./accounts";
import { BaileysManager } from "./baileysManager";
import { cloudApiProvider } from "./cloudApi";
import { CONTROL_CHANNEL, type ControlAction } from "./control";
import { processWhatsAppSend } from "./sender";
import { whatsappQueueName } from "./sendQueue";
import type { WhatsAppProvider } from "./types";

const log = logger.child({ module: "whatsapp:runtime" });
const RECONCILE_MS = 30_000;

/**
 * Worker-side WhatsApp runtime: owns Baileys sockets, starts a send worker
 * per connected account, reconciles accounts with their desired state (also
 * after a crash or restart), and listens for Connect/Disconnect signals.
 */
export class WhatsAppRuntime {
  readonly baileys: BaileysManager;
  private sendWorkers = new Map<string, Worker>();
  private subscriber: ReturnType<typeof createRedisConnection> | null = null;
  private timer: NodeJS.Timeout | null = null;
  private reconciling = false;

  constructor() {
    this.baileys = new BaileysManager({
      onOpen: (id) => this.startSendWorker(id, this.baileys),
      onClose: (id) => this.stopSendWorker(id),
    });
  }

  async start() {
    this.subscriber = createRedisConnection();
    await this.subscriber.subscribe(CONTROL_CHANNEL);
    this.subscriber.on("message", (_ch, raw) => {
      try {
        const { accountId, action } = JSON.parse(raw) as { accountId: string; action: ControlAction };
        void this.handleControl(accountId, action);
      } catch {
        /* ignore malformed */
      }
    });
    await this.reconcile();
    this.timer = setInterval(() => void this.reconcile(), RECONCILE_MS);
    log.info("WhatsApp runtime started");
  }

  private async handleControl(accountId: string, action: ControlAction) {
    try {
      if (action === "logout") {
        // Only the worker holding the socket can log the device out; any worker can clear keys.
        if (this.baileys.isLocal(accountId)) await this.baileys.logout(accountId);
        return;
      }
      if (action === "disconnect") {
        if (this.baileys.isLocal(accountId)) await this.baileys.disconnect(accountId);
        await this.stopSendWorker(accountId);
        return;
      }
      await this.reconcileOne(accountId);
    } catch (err) {
      log.error({ accountId, action, err: (err as Error).message }, "control action failed");
    }
  }

  async reconcile() {
    if (this.reconciling) return;
    this.reconciling = true;
    try {
      const rows = await db.select({ id: whatsappAccounts.id }).from(whatsappAccounts);
      for (const r of rows) await this.reconcileOne(r.id);
    } catch (err) {
      log.error({ err: (err as Error).message }, "reconcile failed");
    } finally {
      this.reconciling = false;
    }
  }

  private async reconcileOne(accountId: string) {
    const [a] = await db.select().from(whatsappAccounts).where(eq(whatsappAccounts.id, accountId));
    if (!a) {
      if (this.baileys.isLocal(accountId)) await this.baileys.disconnect(accountId);
      await this.stopSendWorker(accountId);
      return;
    }
    if (a.provider === "CLOUD_API") {
      // Stateless HTTP provider: any worker may process its queue (the limiter is global).
      if (a.desiredState === "CONNECTED" && a.cloudConfigEnc) await this.startSendWorker(a.id, cloudApiProvider);
      else await this.stopSendWorker(a.id);
      return;
    }
    if (!env.WHATSAPP_ALLOW_BAILEYS) return;
    if (a.desiredState === "CONNECTED") {
      if (this.baileys.isLocal(a.id)) return;
      const held = await redis.exists(lockKey(a.id));
      if (!held) await this.baileys.connect(a.id);
    } else if (this.baileys.isLocal(a.id)) {
      await this.baileys.disconnect(a.id);
    }
  }

  private async startSendWorker(accountId: string, provider: WhatsAppProvider) {
    if (this.sendWorkers.has(accountId)) return;
    const worker = new Worker(
      whatsappQueueName(accountId),
      async (job: Job) => {
        const { messageId } = job.data as { messageId: string };
        const isFinalAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
        const outcome = await processWhatsAppSend(messageId, provider, { isFinalAttempt });
        const [m] = await db.select({ campaignId: outreachMessages.campaignId }).from(outreachMessages).where(eq(outreachMessages.id, messageId));
        if (m && outcome !== "deferred") await maybeAdvanceCampaign(m.campaignId);
        return outcome;
      },
      {
        connection: createRedisConnection(),
        concurrency: 1,
        // A fixed, documented throughput cap per account (no randomization).
        limiter: { max: Math.max(1, env.WHATSAPP_SEND_PER_MINUTE), duration: 60_000 },
      }
    );
    worker.on("failed", (job, err) => log.warn({ accountId, jobId: job?.id, err: err.message }, "WhatsApp send attempt failed"));
    this.sendWorkers.set(accountId, worker);
    log.info({ accountId, provider: provider.kind }, "WhatsApp send worker started");
  }

  private async stopSendWorker(accountId: string) {
    const w = this.sendWorkers.get(accountId);
    if (!w) return;
    this.sendWorkers.delete(accountId);
    await w.close().catch(() => undefined);
  }

  async close() {
    if (this.timer) clearInterval(this.timer);
    await this.subscriber?.quit().catch(() => undefined);
    await Promise.all([...this.sendWorkers.keys()].map((id) => this.stopSendWorker(id)));
    await this.baileys.shutdown();
  }
}
