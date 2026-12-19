import dns from "node:dns";
import net from "node:net";
import { Agent, fetch as undiciFetch, type RequestInit, type Response } from "undici";
import { env } from "./env";

/**
 * SSRF protection for every outbound request made on behalf of discovered
 * URLs (crawler, directories, search providers).
 *
 * - Only http: and https: URLs.
 * - Hostnames like localhost / *.internal / metadata endpoints are refused.
 * - IP literals and every DNS answer are checked against private, loopback,
 *   link-local (incl. 169.254.169.254 cloud metadata), CGNAT, multicast and
 *   reserved ranges. The check runs inside the connection's DNS lookup, so a
 *   name cannot resolve to a public IP for the check and a private one for
 *   the connection (DNS rebinding).
 * - Redirects are followed manually (max 5) and every hop is re-validated.
 *
 * CRAWLER_ALLOW_PRIVATE_HOSTS=true disables the address checks — only for
 * local tests against 127.0.0.1 fixtures.
 */

export class BlockedUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BlockedUrlError";
  }
}

const BLOCKED_HOSTNAME_RE = /(^|\.)(localhost|localdomain|internal|local|home\.arpa)$|^metadata(\.google\.internal)?$|^instance-data$/i;

function ipv4ToInt(ip: string): number {
  return ip.split(".").reduce((acc, o) => (acc << 8) + Number(o), 0) >>> 0;
}

const V4_BLOCKED: [string, number][] = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
];

function v4Blocked(ip: string): boolean {
  const n = ipv4ToInt(ip);
  return V4_BLOCKED.some(([base, bits]) => {
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
    return (n & mask) === (ipv4ToInt(base) & mask);
  });
}

/** True for any address a crawler must never connect to. */
export function isBlockedAddress(ip: string): boolean {
  const kind = net.isIP(ip);
  if (kind === 4) return v4Blocked(ip);
  if (kind !== 6) return true;
  const lower = ip.toLowerCase();
  const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return v4Blocked(mapped[1]);
  if (lower === "::" || lower === "::1") return true;
  const first = parseInt(lower.split(":")[0] || "0", 16);
  if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((first & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  if (lower.startsWith("2001:db8:") || lower.startsWith("2001:0db8:")) return true; // documentation
  if (lower.startsWith("64:ff9b::")) return true; // NAT64 can reach IPv4 internals
  return false;
}

function allowPrivate(): boolean {
  return env.CRAWLER_ALLOW_PRIVATE_HOSTS;
}

/** Protocol and hostname/IP-literal checks that need no DNS. */
export function assertUrlAllowed(raw: string | URL): URL {
  let u: URL;
  try {
    u = typeof raw === "string" ? new URL(raw) : raw;
  } catch {
    throw new BlockedUrlError("invalid URL");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new BlockedUrlError(`protocol not allowed: ${u.protocol}`);
  if (u.username || u.password) throw new BlockedUrlError("credentials in URL are not allowed");
  if (allowPrivate()) return u;
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (net.isIP(host)) {
    if (isBlockedAddress(host)) throw new BlockedUrlError(`address not allowed: ${host}`);
  } else if (BLOCKED_HOSTNAME_RE.test(host) || !host.includes(".")) {
    throw new BlockedUrlError(`host not allowed: ${host}`);
  }
  return u;
}

type LookupAddress = { address: string; family: number };

/** dns.lookup replacement used for every connection of the safe agent. */
export function safeLookup(
  hostname: string,
  options: dns.LookupOptions,
  callback: (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void
) {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, []);
    const list = addresses as LookupAddress[];
    if (!allowPrivate()) {
      const bad = list.find((a) => isBlockedAddress(a.address));
      if (bad) return callback(new BlockedUrlError(`${hostname} resolves to a blocked address (${bad.address})`) as NodeJS.ErrnoException, []);
    }
    if (options.all) return callback(null, list);
    return callback(null, list[0].address, list[0].family);
  });
}

let agent: Agent | null = null;
function safeAgent(): Agent {
  if (!agent) agent = new Agent({ connect: { lookup: safeLookup as any }, connections: 64 });
  return agent;
}

export const MAX_REDIRECTS = 5;

/**
 * fetch() with SSRF checks on every hop. Returns the final response and URL.
 * Redirect responses are consumed; the caller only sees the last one.
 */
export async function safeFetch(rawUrl: string, init: RequestInit = {}): Promise<{ response: Response; url: string }> {
  let url = assertUrlAllowed(rawUrl).toString();
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    let response: Response;
    try {
      response = await undiciFetch(url, { ...init, redirect: "manual", dispatcher: safeAgent() });
    } catch (err) {
      // undici wraps the lookup error in `cause`.
      const cause = (err as { cause?: unknown }).cause;
      if (cause instanceof BlockedUrlError) throw cause;
      throw err;
    }
    const location = response.headers.get("location");
    if (response.status >= 300 && response.status < 400 && location) {
      await response.body?.cancel().catch(() => {});
      url = assertUrlAllowed(new URL(location, url)).toString();
      continue;
    }
    return { response, url };
  }
  throw new BlockedUrlError(`more than ${MAX_REDIRECTS} redirects`);
}
