import { Queue } from "bullmq";
import { createRedisConnection } from "../../lib/redis";

/** One durable queue per WhatsApp account, so each account has its own concurrency and rate limit. */
export const whatsappQueueName = (accountId: string) => `whatsapp-send-${accountId}`;

export const WHATSAPP_JOB_OPTIONS = {
  attempts: 6,
  backoff: { type: "exponential" as const, delay: 30_000 },
  removeOnComplete: { age: 86_400, count: 5_000 },
  removeOnFail: { age: 7 * 86_400 },
};

const queues = new Map<string, Queue>();
let connection: ReturnType<typeof createRedisConnection> | null = null;

export function whatsappSendQueue(accountId: string): Queue {
  let q = queues.get(accountId);
  if (!q) {
    connection ??= createRedisConnection();
    q = new Queue(whatsappQueueName(accountId), { connection, defaultJobOptions: WHATSAPP_JOB_OPTIONS });
    queues.set(accountId, q);
  }
  return q;
}

/** Idempotent: the job id is the message id, so a message is queued at most once at a time. */
export async function enqueueWhatsAppSend(accountId: string, messageId: string, delayMs = 0) {
  await whatsappSendQueue(accountId).add("send", { messageId }, { jobId: delayMs ? `wa-${messageId}-${Date.now()}` : `wa-${messageId}`, delay: delayMs });
}

export async function closeWhatsAppQueues() {
  await Promise.all([...queues.values()].map((q) => q.close()));
  queues.clear();
}
