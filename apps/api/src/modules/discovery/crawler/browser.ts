import { chromium, type Browser } from "playwright";
import dns from "node:dns";
import net from "node:net";
import { logger } from "../../../lib/logger";
import { env } from "../../../lib/env";
import { assertUrlAllowed, isBlockedAddress } from "../../../lib/safeFetch";

const log = logger.child({ module: "discovery:browser" });
const MAX_PAGES = 2;

let browserPromise: Promise<Browser> | null = null;
let active = 0;
const waiters: (() => void)[] = [];

async function acquire() {
  if (active < MAX_PAGES) {
    active++;
    return;
  }
  await new Promise<void>((resolve) => waiters.push(resolve));
  active++;
}

function release() {
  active--;
  waiters.shift()?.();
}

function getBrowser(): Promise<Browser> {
  if (!browserPromise) {
    browserPromise = chromium
      .launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined })
      .catch((err) => {
        browserPromise = null;
        throw err;
      });
  }
  return browserPromise;
}

/**
 * Renders a JavaScript-built page. One shared browser, at most MAX_PAGES
 * pages at once — used only as a fallback when plain HTTP returns an empty
 * shell, never for every URL.
 */
export async function renderPage(url: string, userAgent: string, timeoutMs: number): Promise<string | null> {
  await acquire();
  let context;
  try {
    const browser = await getBrowser();
    // Isolated context (no shared storage) with downloads off and every request
    // — navigation, redirects, subresources — checked against the SSRF policy.
    context = await browser.newContext({ userAgent, acceptDownloads: false, serviceWorkers: "block" });
    await context.route("**/*", async (route) => {
      try {
        const u = assertUrlAllowed(route.request().url());
        const host = u.hostname.replace(/^\[|\]$/g, "");
        if (!env.CRAWLER_ALLOW_PRIVATE_HOSTS && !net.isIP(host)) {
          const addrs = await dns.promises.lookup(host, { all: true });
          if (addrs.some((a) => isBlockedAddress(a.address))) return route.abort("blockedbyclient");
        }
        return route.continue();
      } catch {
        return route.abort("blockedbyclient");
      }
    });
    const page = await context.newPage();
    await page.goto(url, { waitUntil: "networkidle", timeout: timeoutMs });
    return await page.content();
  } catch (err) {
    log.warn({ url, err: (err as Error).message }, "browser render failed");
    return null;
  } finally {
    await context?.close().catch(() => {});
    release();
  }
}

export async function closeBrowser() {
  const p = browserPromise;
  browserPromise = null;
  if (p) await (await p).close().catch(() => {});
}
