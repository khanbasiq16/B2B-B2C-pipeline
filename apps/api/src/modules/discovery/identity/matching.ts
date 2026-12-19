import { normalizeCompanyName } from "../../../lib/cleaning";

/**
 * Confidence-based business identity matching. Pure functions; the DB side
 * lives in resolver.ts.
 *
 * Weights: exact domain and exact business social profile are strong;
 * phone and on-domain business email are supporting; free-mail addresses and
 * similar names are weak. A merge needs a strong signal AND a total of at
 * least MERGE_THRESHOLD; anything between FLAG_THRESHOLD and that is flagged
 * for review and both records are kept.
 */

export interface IdentityRecord {
  domain?: string | null;
  email?: string | null;
  phone?: string | null;
  facebook?: string | null;
  instagram?: string | null;
  linkedin?: string | null;
  companyName?: string | null;
}

export interface MatchSignal {
  signal: "domain" | "social" | "phone" | "business_email" | "freemail_email" | "name_exact" | "name_similar";
  value: string;
  weight: number;
}

export type MatchDecision = "MERGE" | "FLAG" | "NONE";

export const MERGE_THRESHOLD = 90;
export const FLAG_THRESHOLD = 30;

const FREE_MAIL = new Set([
  "gmail.com", "googlemail.com", "yahoo.com", "ymail.com", "hotmail.com", "outlook.com", "live.com", "msn.com",
  "aol.com", "icloud.com", "me.com", "mac.com", "protonmail.com", "proton.me", "gmx.com", "mail.com", "zoho.com",
  "comcast.net", "att.net", "sbcglobal.net", "verizon.net", "bellsouth.net", "cox.net", "charter.net",
]);

export function isFreeMail(email: string): boolean {
  return FREE_MAIL.has((email.split("@")[1] ?? "").toLowerCase());
}

/** Canonical social profile key, e.g. "facebook.com/acmeroofing". Null for generic pages. */
export function socialKey(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase().replace(/^(www|m|mobile)\./, "");
    const path = u.pathname.replace(/\/+$/, "").toLowerCase();
    if (!path || path === "/" || /^\/(pages|groups|profile\.php|sharer|share|home)$/.test(path)) return null;
    return `${host}${path}`;
  } catch {
    return null;
  }
}

function nameTokens(name: string): Set<string> {
  return new Set(
    normalizeCompanyName(name)
      .split(/\s+/)
      .filter((t) => t.length > 1)
  );
}

export function nameSimilarity(a: string, b: string): number {
  const ta = nameTokens(a);
  const tb = nameTokens(b);
  if (ta.size === 0 || tb.size === 0) return 0;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  return inter / (ta.size + tb.size - inter);
}

export function scoreMatch(a: IdentityRecord, b: IdentityRecord): { score: number; signals: MatchSignal[]; decision: MatchDecision } {
  const signals: MatchSignal[] = [];
  if (a.domain && b.domain && a.domain.toLowerCase() === b.domain.toLowerCase()) {
    signals.push({ signal: "domain", value: a.domain.toLowerCase(), weight: 100 });
  }
  for (const net of ["facebook", "instagram", "linkedin"] as const) {
    const ka = socialKey(a[net]);
    if (ka && ka === socialKey(b[net])) signals.push({ signal: "social", value: ka, weight: 60 });
  }
  if (a.phone && b.phone && a.phone === b.phone) signals.push({ signal: "phone", value: a.phone, weight: 30 });
  if (a.email && b.email && a.email.toLowerCase() === b.email.toLowerCase()) {
    const free = isFreeMail(a.email);
    signals.push({ signal: free ? "freemail_email" : "business_email", value: a.email.toLowerCase(), weight: free ? 10 : 30 });
  }
  if (a.companyName && b.companyName) {
    if (normalizeCompanyName(a.companyName) === normalizeCompanyName(b.companyName)) {
      signals.push({ signal: "name_exact", value: a.companyName, weight: 15 });
    } else if (nameSimilarity(a.companyName, b.companyName) >= 0.6) {
      signals.push({ signal: "name_similar", value: `${a.companyName} ~ ${b.companyName}`, weight: 5 });
    }
  }
  const score = signals.reduce((s, x) => s + x.weight, 0);
  const strong = signals.some((s) => s.signal === "domain" || s.signal === "social");
  const decision: MatchDecision = strong && score >= MERGE_THRESHOLD ? "MERGE" : score >= FLAG_THRESHOLD ? "FLAG" : "NONE";
  return { score, signals, decision };
}
