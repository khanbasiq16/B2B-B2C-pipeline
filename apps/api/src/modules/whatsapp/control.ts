import { redis } from "../../lib/redis";

/** API → worker signal: "re-check this account now". The DB desired_state is the source of truth. */
export const CONTROL_CHANNEL = "wa:control";

export type ControlAction = "connect" | "disconnect" | "logout" | "sync";

export async function publishControl(accountId: string, action: ControlAction) {
  await redis.publish(CONTROL_CHANNEL, JSON.stringify({ accountId, action }));
}
