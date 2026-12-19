/**
 * Baileys is ESM-only; this API is CommonJS. A real dynamic import (not
 * rewritten by tsc into require) loads it lazily, only in the worker that
 * runs WhatsApp sessions. Tests replace it with `setBaileysModuleForTests`.
 */
export type BaileysModule = typeof import("baileys");

const dynamicImport = new Function("s", "return import(s)") as (s: string) => Promise<any>;
let cached: Promise<BaileysModule> | null = null;

export function loadBaileys(): Promise<BaileysModule> {
  if (!cached) {
    cached = dynamicImport("baileys")
      // Inside a VM context (the vitest runner) Function-created imports are unavailable; its own import() works there.
      .catch((err: Error) => (/dynamic import callback/i.test(err.message) ? import("baileys") : Promise.reject(err)))
      .then((m: any) => (m?.makeWASocket ? m : m?.default ?? m) as BaileysModule);
  }
  return cached;
}

export function setBaileysModuleForTests(mod: unknown | null) {
  cached = mod ? Promise.resolve(mod as BaileysModule) : null;
}
