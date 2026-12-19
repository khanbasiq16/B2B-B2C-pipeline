import { BlockedUrlError, safeFetch } from "../../../lib/safeFetch";

export interface FetchOptions {
  userAgent: string;
  timeoutMs: number;
  maxBytes: number;
  /** Accept only HTML responses (default true). */
  htmlOnly?: boolean;
}

export interface FetchResult {
  /** Final URL after redirects. */
  url: string;
  status: number | null;
  contentType: string | null;
  body: string | null;
  truncated: boolean;
  error?: string;
}

/**
 * Fetches one URL with a timeout and a hard response-size cap. Bodies are
 * streamed and cut at maxBytes so a huge or endless response can't exhaust
 * memory. Non-HTML responses are not read when htmlOnly is set.
 */
export async function fetchPage(url: string, opts: FetchOptions): Promise<FetchResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
  try {
    // SSRF-safe: blocked addresses and every redirect hop are checked.
    const { response: res, url: finalUrl } = await safeFetch(url, {
      signal: controller.signal,
      headers: {
        "User-Agent": opts.userAgent,
        Accept: opts.htmlOnly === false ? "*/*" : "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1",
        "Accept-Language": "en-US,en;q=0.8",
      },
    });
    const contentType = res.headers.get("content-type");
    if (opts.htmlOnly !== false && contentType && !/text\/html|application\/xhtml\+xml/i.test(contentType)) {
      await res.body?.cancel().catch(() => {});
      return { url: finalUrl, status: res.status, contentType, body: null, truncated: false, error: `not HTML (${contentType})` };
    }
    if (!res.body) return { url: finalUrl, status: res.status, contentType, body: "", truncated: false };

    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    let truncated = false;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (total + value.byteLength > opts.maxBytes) {
        chunks.push(value.subarray(0, opts.maxBytes - total));
        truncated = true;
        await reader.cancel().catch(() => {});
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
    const body = new TextDecoder("utf-8", { fatal: false }).decode(Buffer.concat(chunks));
    return { url: finalUrl, status: res.status, contentType, body, truncated };
  } catch (err) {
    const e = err as Error & { cause?: Error };
    const message =
      e.name === "AbortError" ? `timed out after ${opts.timeoutMs}ms` : e instanceof BlockedUrlError ? `blocked: ${e.message}` : e.cause?.message ?? e.message;
    return { url, status: null, contentType: null, body: null, truncated: false, error: message };
  } finally {
    clearTimeout(timer);
  }
}
