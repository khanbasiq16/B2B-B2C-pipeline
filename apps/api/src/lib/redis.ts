import IORedis from "ioredis";
import { env } from "./env";

// BullMQ requires this exact setting on the connection it's handed.
export function createRedisConnection() {
  return new IORedis(env.REDIS_URL, { maxRetriesPerRequest: null });
}

export const redis = createRedisConnection();
