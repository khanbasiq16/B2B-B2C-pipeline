import { and, eq, inArray } from "drizzle-orm";
import type { AuthenticationCreds, AuthenticationState, SignalDataTypeMap, SignalDataSet } from "baileys";
import { db } from "../../db/client";
import { whatsappAuthState } from "../../db/schema";
import { decryptSecret, encryptSecret, isEncryptionConfigured } from "../../ai/crypto";
import { loadBaileys } from "./baileysLoader";

const CREDS = { type: "creds", keyId: "_" };

/**
 * Baileys auth state kept in Postgres, one row per key, every value encrypted
 * with AES-256-GCM (AI_CONFIG_ENCRYPTION_KEY). Nothing is written to disk and
 * nothing here is ever returned to the frontend or logged.
 */
export async function useDbAuthState(accountId: string): Promise<{
  state: AuthenticationState;
  saveCreds: () => Promise<void>;
  clear: () => Promise<void>;
}> {
  if (!isEncryptionConfigured()) {
    throw new Error("AI_CONFIG_ENCRYPTION_KEY is not set: WhatsApp session keys are never stored unencrypted");
  }
  const { BufferJSON, initAuthCreds, proto } = await loadBaileys();
  const encode = (value: unknown) => encryptSecret(JSON.stringify(value, BufferJSON.replacer));
  const decode = (enc: string) => JSON.parse(decryptSecret(enc), BufferJSON.reviver);

  const [credsRow] = await db
    .select()
    .from(whatsappAuthState)
    .where(and(eq(whatsappAuthState.accountId, accountId), eq(whatsappAuthState.type, CREDS.type), eq(whatsappAuthState.keyId, CREDS.keyId)));
  const creds: AuthenticationCreds = credsRow ? decode(credsRow.valueEnc) : initAuthCreds();

  const upsert = async (tx: Pick<typeof db, "insert">, type: string, keyId: string, value: unknown) => {
    const valueEnc = encode(value);
    await tx
      .insert(whatsappAuthState)
      .values({ accountId, type, keyId, valueEnc })
      .onConflictDoUpdate({ target: [whatsappAuthState.accountId, whatsappAuthState.type, whatsappAuthState.keyId], set: { valueEnc, updatedAt: new Date() } });
  };

  const state: AuthenticationState = {
    creds,
    keys: {
      get: async <T extends keyof SignalDataTypeMap>(type: T, ids: string[]) => {
        const out: { [id: string]: SignalDataTypeMap[T] } = {};
        if (!ids.length) return out;
        const rows = await db
          .select({ keyId: whatsappAuthState.keyId, valueEnc: whatsappAuthState.valueEnc })
          .from(whatsappAuthState)
          .where(and(eq(whatsappAuthState.accountId, accountId), eq(whatsappAuthState.type, type), inArray(whatsappAuthState.keyId, ids)));
        for (const r of rows) {
          let value = decode(r.valueEnc);
          if (type === "app-state-sync-key" && value) value = proto.Message.AppStateSyncKeyData.fromObject(value);
          out[r.keyId] = value;
        }
        return out;
      },
      // Transactional: a partial key write would corrupt the Signal session.
      set: async (data: SignalDataSet) => {
        await db.transaction(async (tx) => {
          for (const type of Object.keys(data) as (keyof SignalDataTypeMap)[]) {
            const entries = data[type] ?? {};
            for (const [keyId, value] of Object.entries(entries)) {
              if (value === null || value === undefined) {
                await tx
                  .delete(whatsappAuthState)
                  .where(and(eq(whatsappAuthState.accountId, accountId), eq(whatsappAuthState.type, type), eq(whatsappAuthState.keyId, keyId)));
              } else {
                await upsert(tx, type, keyId, value);
              }
            }
          }
        });
      },
      clear: async () => {
        await db.delete(whatsappAuthState).where(eq(whatsappAuthState.accountId, accountId));
      },
    },
  };

  return {
    state,
    saveCreds: () => upsert(db, CREDS.type, CREDS.keyId, state.creds),
    clear: () => clearAuthState(accountId),
  };
}

export async function clearAuthState(accountId: string) {
  await db.delete(whatsappAuthState).where(eq(whatsappAuthState.accountId, accountId));
}

export async function hasStoredSession(accountId: string): Promise<boolean> {
  const rows = await db
    .select({ k: whatsappAuthState.keyId })
    .from(whatsappAuthState)
    .where(and(eq(whatsappAuthState.accountId, accountId), eq(whatsappAuthState.type, CREDS.type)))
    .limit(1);
  return rows.length > 0;
}
