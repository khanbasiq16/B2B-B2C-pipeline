import crypto from "node:crypto";
import QRCode from "qrcode";
import { eq } from "drizzle-orm";
import { db } from "../../db/client";
import { outreachMessages } from "../../db/schema";
import { logger } from "../../lib/logger";
import { redis } from "../../lib/redis";
import { getAccount, lockKey, qrKey, QR_TTL_SECONDS, setAccountStatus } from "./accounts";
import { clearAuthState, useDbAuthState } from "./authStore";
import { loadBaileys } from "./baileysLoader";
import { e164ToJid, jidToE164 } from "./phone";
import { applyDeliveryStatus, handleInboundMessage } from "./statusUpdates";
import { NotConnectedError, PermanentSendError, type WhatsAppProvider } from "./types";

import { pauseSending } from "./guardrails";

const log = logger.child({ module: "whatsapp:baileys" });

/** Baileys DisconnectReason codes (Boom statusCode on lastDisconnect.error). */
export const DISCONNECT = {
  loggedOut: 401,
  forbidden: 403,
  timedOut: 408,
  multideviceMismatch: 411,
  connectionClosed: 428,
  connectionReplaced: 440,
  badSession: 500,
  unavailableService: 503,
  restartRequired: 515,
} as const;

export type CloseAction =
  | { kind: "logged_out" }
  | { kind: "stop"; reason: string }
  | { kind: "reconnect"; delayMs: number }
  | { kind: "qr_expired" };

const MAX_RECONNECT_ATTEMPTS = 8;

/** What to do after the socket closed. Pure, so it's unit-tested. */
export function decideOnClose(statusCode: number | undefined, ctx: { attempts: number; everOpened: boolean; registered: boolean }): CloseAction {
  switch (statusCode) {
    case DISCONNECT.loggedOut:
      return { kind: "logged_out" };
    case DISCONNECT.forbidden:
      return { kind: "stop", reason: "WhatsApp refused this account (403 forbidden)" };
    case DISCONNECT.multideviceMismatch:
      return { kind: "stop", reason: "Multi-device mismatch (411): re-link the device" };
    case DISCONNECT.connectionReplaced:
      return { kind: "stop", reason: "Another session opened with the same credentials (440 connection replaced)" };
    case DISCONNECT.restartRequired:
      return { kind: "reconnect", delayMs: 0 };
  }
  // Waiting for a QR scan that never came: stop instead of looping QR codes forever.
  if (!ctx.registered && !ctx.everOpened && statusCode === DISCONNECT.timedOut) return { kind: "qr_expired" };
  if (ctx.attempts >= MAX_RECONNECT_ATTEMPTS) return { kind: "stop", reason: `Gave up after ${ctx.attempts} reconnect attempts (last code ${statusCode ?? "unknown"})` };
  return { kind: "reconnect", delayMs: Math.min(30_000, 1_000 * 2 ** ctx.attempts) };
}

/** Baileys message status numbers → ours (0 ERROR, 1 PENDING, 2 SERVER_ACK, 3 DELIVERY_ACK, 4 READ, 5 PLAYED). */
export function mapBaileysStatus(n: number | null | undefined): "SENT" | "DELIVERED" | "READ" | "FAILED" | null {
  switch (n) {
    case 0:
      return "FAILED";
    case 2:
      return "SENT";
    case 3:
      return "DELIVERED";
    case 4:
    case 5:
      return "READ";
    default:
      return null;
  }
}

interface Session {
  accountId: string;
  sock: any;
  token: string;
  heartbeat: NodeJS.Timeout | null;
  reconnectTimer: NodeJS.Timeout | null;
  attempts: number;
  everOpened: boolean;
  open: boolean;
  stopping: boolean;
}

export interface ManagerHooks {
  /** The session opened: start the account's send worker. */
  onOpen?: (accountId: string) => Promise<void> | void;
  /** The session closed for good (or is reconnecting): stop sending. */
  onClose?: (accountId: string) => Promise<void> | void;
}

const LOCK_TTL_MS = 60_000;
const HEARTBEAT_MS = 20_000;

const RELEASE_LUA = `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end`;
const RENEW_LUA = `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("pexpire", KEYS[1], ARGV[2]) else return 0 end`;

/**
 * Runs Baileys sockets inside the worker process: one socket per account,
 * guarded by a Redis lock so two workers never open the same number (that
 * would make WhatsApp close both with 440). Auth state lives encrypted in
 * Postgres. The QR code is kept in Redis for 60 s and only served to
 * authenticated admins; nothing secret is logged.
 */
export class BaileysManager implements WhatsAppProvider {
  readonly kind = "BAILEYS" as const;
  private sessions = new Map<string, Session>();
  private connecting = new Set<string>();
  private shuttingDown = false;

  constructor(private hooks: ManagerHooks = {}) {}

  isLocal(accountId: string) {
    return this.sessions.has(accountId);
  }

  isOpen(accountId: string) {
    return this.sessions.get(accountId)?.open ?? false;
  }

  localAccounts() {
    return [...this.sessions.keys()];
  }

  /** Opens (or re-opens) the account's socket if this worker can take its lock. */
  async connect(accountId: string): Promise<boolean> {
    if (this.shuttingDown || this.connecting.has(accountId)) return false;
    const existing = this.sessions.get(accountId);
    if (existing && !existing.stopping) return true;
    this.connecting.add(accountId);
    try {
      const token = existing?.token ?? crypto.randomUUID();
      if (!existing) {
        const ok = await redis.set(lockKey(accountId), token, "PX", LOCK_TTL_MS, "NX");
        if (ok !== "OK") {
          log.info({ accountId }, "session is held by another worker; not connecting here");
          return false;
        }
      }
      const session: Session = existing ?? {
        accountId,
        sock: null,
        token,
        heartbeat: null,
        reconnectTimer: null,
        attempts: 0,
        everOpened: false,
        open: false,
        stopping: false,
      };
      this.sessions.set(accountId, session);
      if (!session.heartbeat) {
        session.heartbeat = setInterval(() => {
          redis
            .eval(RENEW_LUA, 1, lockKey(accountId), session.token, String(LOCK_TTL_MS))
            .then((r) => {
              if (Number(r) !== 1) {
                log.warn({ accountId }, "lost the session lock; closing the local socket");
                void this.teardown(accountId, { status: "ERROR", error: "Session lock lost to another worker" });
              }
            })
            .catch(() => undefined);
        }, HEARTBEAT_MS);
      }
      await this.openSocket(session);
      return true;
    } catch (err) {
      log.error({ accountId, err: (err as Error).message }, "could not start WhatsApp session");
      await setAccountStatus(accountId, "ERROR", { lastError: (err as Error).message.slice(0, 300) });
      await this.teardown(accountId, null);
      return false;
    } finally {
      this.connecting.delete(accountId);
    }
  }

  private async openSocket(session: Session) {
    const { accountId } = session;
    const baileys = await loadBaileys();
    const { state, saveCreds } = await useDbAuthState(accountId);
    const registered = Boolean((state.creds as { registered?: boolean }).registered || state.creds.me);
    await setAccountStatus(accountId, session.attempts > 0 ? "RECONNECTING" : "CONNECTING", { lastError: null });

    const baileysLogger = logger.child({ module: "baileys", accountId }, { level: process.env.WHATSAPP_LOG_LEVEL ?? "warn" });
    const sock = baileys.makeWASocket({
      auth: { creds: state.creds, keys: baileys.makeCacheableSignalKeyStore(state.keys, baileysLogger as any) },
      logger: baileysLogger as any,
      browser: baileys.Browsers.ubuntu("Lead Outreach"),
      markOnlineOnConnect: false,
      syncFullHistory: false,
      // Lets WhatsApp re-request a message we sent (decryption retry) without storing anything new.
      getMessage: async (key: { id?: string | null }) => {
        if (!key.id) return undefined;
        const [m] = await db.select({ body: outreachMessages.body }).from(outreachMessages).where(eq(outreachMessages.providerMessageId, key.id));
        return m ? ({ conversation: m.body } as any) : undefined;
      },
    } as any);
    session.sock = sock;

    sock.ev.on("creds.update", () => {
      saveCreds().catch((err: Error) => log.error({ accountId, err: err.message }, "failed to persist WhatsApp credentials"));
    });

    sock.ev.on("connection.update", (update: any) => {
      void this.onConnectionUpdate(session, update, registered).catch((err) => log.error({ accountId, err: (err as Error).message }, "connection update handler failed"));
    });

    sock.ev.on("messages.update", (updates: any[]) => {
      for (const u of updates ?? []) {
        if (!u?.key?.fromMe || !u.key.id) continue;
        const status = mapBaileysStatus(u.update?.status);
        if (status) void applyDeliveryStatus(u.key.id, status, { provider: "BAILEYS", raw: u.update?.status }).catch(() => undefined);
      }
    });

    sock.ev.on("messages.upsert", (event: any) => {
      if (event?.type !== "notify") return;
      for (const m of event.messages ?? []) {
        if (!m?.key || m.key.fromMe) continue;
        const from = jidToE164(m.key.remoteJid) ?? jidToE164(m.key.remoteJidAlt) ?? jidToE164(m.key.senderPn);
        if (!from) continue;
        const text = m.message?.conversation ?? m.message?.extendedTextMessage?.text ?? null;
        void handleInboundMessage(from, text, "WhatsApp reply (Baileys)").catch(() => undefined);
      }
    });
  }

  private async onConnectionUpdate(session: Session, update: any, registered: boolean) {
    const { accountId } = session;
    if (update.qr) {
      const dataUrl = await QRCode.toDataURL(update.qr, { margin: 1, width: 280 });
      await redis.set(qrKey(accountId), dataUrl, "EX", QR_TTL_SECONDS);
      await setAccountStatus(accountId, "QR_READY");
    }
    if (update.connection === "open") {
      session.open = true;
      session.everOpened = true;
      session.attempts = 0;
      await redis.del(qrKey(accountId));
      const phone = jidToE164(session.sock?.user?.id);
      await setAccountStatus(accountId, "CONNECTED", { phoneNumber: phone, lastConnectedAt: new Date(), lastError: null });
      log.info({ accountId }, "WhatsApp session connected");
      await this.hooks.onOpen?.(accountId);
      return;
    }
    if (update.connection !== "close") return;

    session.open = false;
    await this.hooks.onClose?.(accountId);
    if (session.stopping || this.shuttingDown) return;
    const code: number | undefined = update.lastDisconnect?.error?.output?.statusCode;
    const action = decideOnClose(code, { attempts: session.attempts, everOpened: session.everOpened, registered });
    log.warn({ accountId, code, action: action.kind }, "WhatsApp connection closed");
    switch (action.kind) {
      case "logged_out":
        await clearAuthState(accountId);
        await this.teardown(accountId, { status: "LOGGED_OUT", error: "Logged out from the phone (401); scan a new QR code to link again", desired: "DISCONNECTED" });
        return;
      case "stop":
        // 403: WhatsApp refused the number — keep sending paused until an admin has looked at it.
        if (code === DISCONNECT.forbidden) await pauseSending(accountId, "WhatsApp refused this number (403). It may be restricted; check WhatsApp on the phone before resuming.").catch(() => undefined);
        await this.teardown(accountId, { status: "ERROR", error: action.reason, desired: "DISCONNECTED" });
        return;
      case "qr_expired":
        await clearAuthState(accountId);
        await this.teardown(accountId, { status: "DISCONNECTED", error: "QR code was not scanned in time; press Connect to get a new one", desired: "DISCONNECTED" });
        return;
      case "reconnect":
        session.attempts++;
        await setAccountStatus(accountId, "RECONNECTING", { lastDisconnectedAt: new Date(), lastError: code ? `Connection closed (code ${code}); reconnecting` : "Connection closed; reconnecting" });
        session.reconnectTimer = setTimeout(() => {
          session.reconnectTimer = null;
          if (session.stopping || this.shuttingDown) return;
          this.openSocket(session).catch((err) => {
            log.error({ accountId, err: (err as Error).message }, "reconnect failed");
            void this.teardown(accountId, { status: "ERROR", error: (err as Error).message.slice(0, 300) });
          });
        }, action.delayMs);
        return;
    }
  }

  /** Closes the local socket and releases the lock. `status` null leaves the DB row alone. */
  private async teardown(
    accountId: string,
    final: { status: "DISCONNECTED" | "LOGGED_OUT" | "ERROR"; error?: string | null; desired?: "DISCONNECTED" } | null
  ) {
    const s = this.sessions.get(accountId);
    if (s) {
      s.stopping = true;
      s.open = false;
      if (s.heartbeat) clearInterval(s.heartbeat);
      if (s.reconnectTimer) clearTimeout(s.reconnectTimer);
      try {
        s.sock?.end?.(undefined);
      } catch {
        /* already closed */
      }
      this.sessions.delete(accountId);
      await redis.eval(RELEASE_LUA, 1, lockKey(accountId), s.token).catch(() => undefined);
      await this.hooks.onClose?.(accountId);
    }
    await redis.del(qrKey(accountId)).catch(() => undefined);
    if (final) {
      await setAccountStatus(accountId, final.status, {
        lastDisconnectedAt: new Date(),
        lastError: final.error ?? null,
        ...(final.desired ? { desiredState: final.desired } : {}),
      });
    }
  }

  /** User pressed Disconnect: close the socket, keep the linked-device session for a later reconnect. */
  async disconnect(accountId: string) {
    await this.teardown(accountId, { status: "DISCONNECTED", error: null });
  }

  /** User pressed Remove Session: log the device out on WhatsApp (if connected) and delete all keys. */
  async logout(accountId: string) {
    const s = this.sessions.get(accountId);
    if (s?.open) {
      s.stopping = true;
      await s.sock.logout?.().catch(() => undefined);
    }
    await this.teardown(accountId, { status: "LOGGED_OUT", error: null, desired: "DISCONNECTED" });
    await clearAuthState(accountId);
  }

  async sendText(accountId: string, toE164: string, text: string) {
    const s = this.sessions.get(accountId);
    if (!s?.open || !s.sock) throw new NotConnectedError();
    const jid = e164ToJid(toE164);
    // The number must actually be on WhatsApp; a phone number alone proves nothing.
    const check = await s.sock.onWhatsApp(jid).catch(() => undefined);
    const hit = Array.isArray(check) ? check.find((c: { exists: boolean }) => c.exists) : undefined;
    if (!hit) throw new PermanentSendError("This number is not registered on WhatsApp", "NOT_ON_WHATSAPP");
    const sent = await s.sock.sendMessage(hit.jid ?? jid, { text });
    const id = sent?.key?.id;
    if (!id) throw new Error("WhatsApp did not return a message id");
    return { providerMessageId: id as string };
  }

  /** Graceful shutdown: close sockets without logging out, so the next worker resumes the session. */
  async shutdown() {
    this.shuttingDown = true;
    const local = this.localAccounts();
    await Promise.all(local.map((id) => this.teardown(id, null)));
    // Still linked: the next worker boot reconnects (desired state stays CONNECTED).
    for (const id of local) {
      const a = await getAccount(id);
      if (a?.desiredState === "CONNECTED") await setAccountStatus(id, "RECONNECTING", { lastDisconnectedAt: new Date(), lastError: "Worker restarting" });
    }
  }
}
