import type { CheerioAPI } from "cheerio";
import { isValidEmail, normalizeEmail } from "../../../lib/cleaning";
import { visibleText } from "./visibleText";

export type EmailExtractionMethod = "mailto" | "text" | "cfemail" | "deobfuscated" | "jsonld";

export interface ExtractedEmail {
  email: string;
  method: EmailExtractionMethod;
}

const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,24}/gi;

// "info [at] acme [dot] com", "info(at)acme.com", "info at acme dot com".
// A bare " at " needs an explicit "dot"/"[dot]": "hoop at home. Shop" and
// "item at The Frye Company.com" are sentences, not addresses.
const OBFUSCATED_RE =
  /([a-z0-9._%+-]+)(?:\s*(?:\[at\]|\(at\)|\{at\})\s*([a-z0-9-]+(?:(?:\s*(?:\[dot\]|\(dot\)|\{dot\})\s*|\s+dot\s+|\.)[a-z0-9-]+)+)|\s+at\s+([a-z0-9-]+(?:(?:\s*(?:\[dot\]|\(dot\)|\{dot\})\s*|\s+dot\s+)[a-z0-9-]+)+))/gi;

// File names and tracking addresses that match the email pattern but aren't contacts.
const JUNK_SUFFIX_RE = /\.(png|jpe?g|gif|webp|svg|avif|css|js|ico|bmp|tiff?)$/i;
const JUNK_DOMAINS = [
  "example.com",
  "example.org",
  "domain.com",
  "email.com",
  "yourdomain.com",
  "yoursite.com",
  "sentry.io",
  "sentry-next.wixpress.com",
  "wixpress.com",
  "sentry.wixpress.com",
];
const JUNK_LOCAL_RE = /^(no-?reply|donotreply|do-not-reply|mailer-daemon|postmaster|abuse)$/i;

export function isUsableContactEmail(email: string): boolean {
  if (!isValidEmail(email)) return false;
  if (JUNK_SUFFIX_RE.test(email)) return false;
  const [local, domain] = email.split("@");
  if (!local || !domain) return false;
  if (JUNK_LOCAL_RE.test(local)) return false;
  if (JUNK_DOMAINS.some((d) => domain === d || domain.endsWith(`.${d}`))) return false;
  // Hash-like local parts (e.g. Sentry DSNs: 32 hex chars) aren't contacts.
  if (/^[a-f0-9]{24,}$/i.test(local)) return false;
  return true;
}

/** Decodes Cloudflare's public email-protection encoding (data-cfemail). */
export function decodeCfEmail(encoded: string): string | null {
  if (!/^[0-9a-f]+$/i.test(encoded) || encoded.length < 4 || encoded.length % 2 !== 0) return null;
  const key = parseInt(encoded.slice(0, 2), 16);
  let out = "";
  for (let i = 2; i < encoded.length; i += 2) {
    out += String.fromCharCode(parseInt(encoded.slice(i, i + 2), 16) ^ key);
  }
  return out;
}

function push(found: Map<string, ExtractedEmail>, raw: string, method: EmailExtractionMethod) {
  const email = normalizeEmail(raw.replace(/^mailto:/i, "").split("?")[0]);
  if (!email || !isUsableContactEmail(email)) return;
  if (!found.has(email)) found.set(email, { email, method });
}

/** Extracts public contact emails from one parsed page. */
export function extractEmails($: CheerioAPI): ExtractedEmail[] {
  const found = new Map<string, ExtractedEmail>();

  $("a[href^='mailto:' i]").each((_, el) => {
    const href = $(el).attr("href") ?? "";
    try {
      push(found, decodeURIComponent(href), "mailto");
    } catch {
      push(found, href, "mailto");
    }
  });

  $("[data-cfemail]").each((_, el) => {
    const decoded = decodeCfEmail($(el).attr("data-cfemail") ?? "");
    if (decoded) push(found, decoded, "cfemail");
  });
  $("a[href*='/cdn-cgi/l/email-protection#']").each((_, el) => {
    const hash = ($(el).attr("href") ?? "").split("#")[1] ?? "";
    const decoded = decodeCfEmail(hash);
    if (decoded) push(found, decoded, "cfemail");
  });

  // Visible text only: scripts, styles and templates hold tracking IDs,
  // third-party widget configs and placeholder addresses, not contacts.
  const text = visibleText($);
  for (const m of text.matchAll(EMAIL_RE)) push(found, m[0], "text");

  for (const m of text.matchAll(OBFUSCATED_RE)) {
    const domain = (m[2] ?? m[3]).replace(/\s*(?:\[dot\]|\(dot\)|\{dot\}|\s+dot\s+)\s*/gi, ".").replace(/\s+/g, "");
    push(found, `${m[1]}@${domain}`, "deobfuscated");
  }

  return [...found.values()];
}

/**
 * Picks the best email for outreach: prefer an address on the business's own
 * domain, then generic role inboxes (info@, contact@, ...), then anything else.
 */
export function pickPrimaryEmail(emails: string[], siteDomain: string | null): string | null {
  if (emails.length === 0) return null;
  const roleRank = (local: string) => {
    const order = ["info", "contact", "hello", "office", "sales", "service", "support", "admin"];
    const i = order.indexOf(local.toLowerCase());
    return i === -1 ? order.length : i;
  };
  const onDomain = (e: string) => {
    if (!siteDomain) return false;
    const d = e.split("@")[1];
    return d === siteDomain || d.endsWith(`.${siteDomain}`) || siteDomain.endsWith(`.${d}`);
  };
  return [...emails].sort((a, b) => {
    const da = onDomain(a) ? 0 : 1;
    const db = onDomain(b) ? 0 : 1;
    if (da !== db) return da - db;
    return roleRank(a.split("@")[0]) - roleRank(b.split("@")[0]);
  })[0];
}
