import { normalizeCompanyName } from "../../lib/cleaning";
import { isFreeMail, nameSimilarity, socialKey } from "../discovery/identity/matching";

/**
 * Lead Database identity matching. Domain alone is not the only signal:
 * name+city, phone, address, business email and social profiles all count.
 *
 *   HIGH   (merge automatically): same domain or business social profile with
 *          score ≥ 90, or the same name + city + street address
 *   MEDIUM (flag for review, keep both): score 40–89
 *   LOW    (separate lead): score < 40
 *
 * Shared phone numbers, free-mail addresses and similar names alone never
 * reach HIGH.
 */

export interface IdentityFields {
  companyName?: string | null;
  domain?: string | null;
  email?: string | null;
  phone?: string | null;
  address?: string | null;
  city?: string | null;
  countryCode?: string | null;
  social?: Record<string, string> | null;
}

export type Confidence = "HIGH" | "MEDIUM" | "LOW";

export interface IdentitySignal {
  signal: string;
  value: string;
  weight: number;
}

const ABBREV: [RegExp, string][] = [
  [/\bstreet\b/g, "st"],
  [/\bavenue\b/g, "ave"],
  [/\broad\b/g, "rd"],
  [/\bboulevard\b/g, "blvd"],
  [/\bsuite\b/g, "ste"],
  [/\bdrive\b/g, "dr"],
  [/\bhighway\b/g, "hwy"],
  [/\bnorth\b/g, "n"],
  [/\bsouth\b/g, "s"],
  [/\beast\b/g, "e"],
  [/\bwest\b/g, "w"],
];

export function normalizeAddress(a: string | null | undefined): string | null {
  if (!a?.trim()) return null;
  let s = a.toLowerCase().replace(/[.,#]/g, " ");
  for (const [re, r] of ABBREV) s = s.replace(re, r);
  s = s.replace(/\s+/g, " ").trim();
  return s.length >= 4 ? s : null;
}

const LEGAL_SUFFIX_RE =
  /\s+(ltd|limited|llc|l l c|inc|incorporated|corp|corporation|co|company|gmbh|ag|plc|pvt|private|pty|sa|sarl|srl|spa|bv|nv|llp|lp|fze|fzco|fzc|est)$/;

/**
 * Name key for matching: case/diacritics-insensitive, punctuation removed,
 * "&" = "and", trailing legal forms dropped ("Acme Ltd" = "Acme"). Keeps
 * non-Latin letters (Arabic, Urdu, …), unlike the ASCII-only campaign helper.
 */
export function normalizedName(name: string): string {
  let s = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  for (let i = 0; i < 2; i++) s = s.replace(LEGAL_SUFFIX_RE, "").trim();
  return s || normalizeCompanyName(name) || name.trim().toLowerCase();
}

const norm = (v: string | null | undefined) => (v ?? "").trim().toLowerCase();

/** Unique identity of a business: its domain, else name + city + phone/address/external id. */
export function identityKey(f: IdentityFields & { externalId?: string }): string {
  if (f.domain) return `d:${f.domain.toLowerCase()}`;
  const tail = f.phone ?? normalizeAddress(f.address) ?? f.externalId ?? "";
  return `n:${normalizedName(f.companyName ?? "")}|${norm(f.city)}|${norm(f.countryCode)}|${tail}`;
}

export function scoreBusinessMatch(a: IdentityFields, b: IdentityFields): { score: number; confidence: Confidence; signals: IdentitySignal[] } {
  const signals: IdentitySignal[] = [];
  if (a.domain && b.domain && a.domain.toLowerCase() === b.domain.toLowerCase()) signals.push({ signal: "domain", value: a.domain, weight: 100 });
  for (const net of ["facebook", "instagram", "linkedin"]) {
    const ka = socialKey(a.social?.[net]);
    if (ka && ka === socialKey(b.social?.[net])) signals.push({ signal: "social", value: ka, weight: 60 });
  }
  const sameName = a.companyName && b.companyName && normalizedName(a.companyName) === normalizedName(b.companyName);
  const sameCity = Boolean(a.city && b.city && norm(a.city) === norm(b.city));
  if (sameName && sameCity) signals.push({ signal: "name_city", value: `${a.companyName} / ${a.city}`, weight: 40 });
  else if (a.companyName && b.companyName && nameSimilarity(a.companyName, b.companyName) >= 0.6) {
    signals.push({ signal: "name_similar", value: `${a.companyName} ~ ${b.companyName}`, weight: 5 });
  }
  const addrA = normalizeAddress(a.address);
  const sameAddress = Boolean(addrA && addrA === normalizeAddress(b.address) && (sameCity || !a.city || !b.city));
  if (sameAddress) signals.push({ signal: "address", value: addrA!, weight: 30 });
  if (a.phone && b.phone && a.phone === b.phone) signals.push({ signal: "phone", value: a.phone, weight: 30 });
  if (a.email && b.email && a.email.toLowerCase() === b.email.toLowerCase()) {
    const free = isFreeMail(a.email);
    signals.push({ signal: free ? "freemail_email" : "business_email", value: a.email.toLowerCase(), weight: free ? 10 : 30 });
  }
  const score = signals.reduce((s, x) => s + x.weight, 0);
  const strongId = signals.some((s) => s.signal === "domain" || s.signal === "social");
  const samePlace = Boolean(sameName && sameCity && sameAddress);
  const confidence: Confidence = (strongId && score >= 90) || samePlace ? "HIGH" : score >= 40 ? "MEDIUM" : "LOW";
  return { score, confidence, signals };
}
