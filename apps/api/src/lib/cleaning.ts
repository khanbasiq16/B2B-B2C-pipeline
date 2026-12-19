// Shared cleaning / normalization / validation used by BOTH the Apify
// ingest pipeline and CSV import (§2 and §15 of the spec), so imported and
// scraped leads are held to the exact same bar before they ever reach the
// qualify -> generate -> queue -> send pipeline.

const DISPOSABLE_EMAIL_DOMAINS = new Set([
  "mailinator.com",
  "guerrillamail.com",
  "10minutemail.com",
  "tempmail.com",
  "yopmail.com",
  "trashmail.com",
  "throwawaymail.com",
]);

// Hosting/website-builder staging subdomains that regularly leak into
// "public" contact emails scraped off a business's own site but are not
// real, monitored addresses (e.g. a leftover developer/staging address).
const STAGING_HOST_FRAGMENTS = [
  "wpfixithosting.com",
  ".ueniweb.com",
  "godaddysites.com",
  "wixsite.com",
  "squarespace.com",
  "localhost",
  "example.com",
  "example.org",
  "test.com",
  "yourdomain.com",
];

export function normalizeDomain(input?: string | null): string | null {
  if (!input) return null;
  let v = input.trim().toLowerCase();
  if (!v) return null;
  try {
    if (!/^https?:\/\//i.test(v)) v = `https://${v}`;
    const url = new URL(v);
    let host = url.hostname.toLowerCase();
    if (host.startsWith("www.")) host = host.slice(4);
    return host || null;
  } catch {
    return null;
  }
}

export function normalizeUrl(input?: string | null): string | null {
  if (!input) return null;
  let v = input.trim();
  if (!v) return null;
  if (!/^https?:\/\//i.test(v)) v = `https://${v}`;
  try {
    const url = new URL(v);
    return url.toString();
  } catch {
    return null;
  }
}

export function normalizeEmail(input?: string | null): string | null {
  if (!input) return null;
  const v = input.trim().toLowerCase();
  if (!v) return null;
  return v;
}

const EMAIL_REGEX = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;

export function isValidEmail(input?: string | null): boolean {
  const email = normalizeEmail(input);
  if (!email) return false;
  if (!EMAIL_REGEX.test(email)) return false;
  const domain = email.split("@")[1] ?? "";
  if (DISPOSABLE_EMAIL_DOMAINS.has(domain)) return false;
  if (STAGING_HOST_FRAGMENTS.some((frag) => domain.includes(frag))) return false;
  return true;
}

export function isValidUrl(input?: string | null): boolean {
  const url = normalizeUrl(input);
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function normalizeCompanyName(input?: string | null): string {
  if (!input) return "";
  return input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export interface RawLeadRecord {
  companyName?: string | null;
  /** Verified individual contact name, if the source actually provides one. */
  contactName?: string | null;
  category?: string | null;
  website?: string | null;
  email?: string | null;
  phone?: string | null;
  address?: string | null;
  city?: string | null;
  state?: string | null;
  country?: string | null;
  googleMapsUrl?: string | null;
  rating?: number | null;
  reviewCount?: number | null;
  linkedin?: string | null;
  facebook?: string | null;
  instagram?: string | null;
  contactPageUrl?: string | null;
  permanentlyClosed?: boolean | null;
  temporarilyClosed?: boolean | null;
}

export interface CleanedLeadRecord {
  companyName: string;
  contactName: string | null;
  category: string | null;
  website: string | null;
  domain: string | null;
  email: string | null;
  phone: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  country: string | null;
  googleMapsUrl: string | null;
  rating: number | null;
  reviewCount: number | null;
  linkedin: string | null;
  facebook: string | null;
  instagram: string | null;
  contactPageUrl: string | null;
}

export interface CleaningResult {
  ok: boolean;
  reason?: string;
  record?: CleanedLeadRecord;
  dedupeKey?: string;
}

/**
 * Cleans + validates one raw record. Does NOT check against the database —
 * callers are responsible for the actual dedupe-against-existing-rows step
 * (kept separate so this function stays pure/testable and batch-friendly).
 */
export function cleanLeadRecord(raw: RawLeadRecord): CleaningResult {
  if (raw.permanentlyClosed || raw.temporarilyClosed) {
    return { ok: false, reason: "business is closed" };
  }

  const companyName = (raw.companyName ?? "").trim();
  if (!companyName) {
    return { ok: false, reason: "missing company name" };
  }

  const website = isValidUrl(raw.website) ? normalizeUrl(raw.website) : null;
  if (!website) {
    return { ok: false, reason: "missing/invalid website" };
  }
  const domain = normalizeDomain(website);

  const email = isValidEmail(raw.email) ? normalizeEmail(raw.email) : null;

  const dedupeKey =
    domain ??
    email ??
    `${normalizeCompanyName(companyName)}::${(raw.city ?? "").trim().toLowerCase()}`;

  return {
    ok: true,
    dedupeKey,
    record: {
      companyName,
      contactName: raw.contactName?.trim() || null,
      category: raw.category?.trim() || null,
      website,
      domain,
      email,
      phone: raw.phone?.trim() || null,
      address: raw.address?.trim() || null,
      city: raw.city?.trim() || null,
      state: raw.state?.trim() || null,
      country: raw.country?.trim() || null,
      googleMapsUrl: isValidUrl(raw.googleMapsUrl) ? normalizeUrl(raw.googleMapsUrl) : null,
      rating: typeof raw.rating === "number" ? raw.rating : null,
      reviewCount: typeof raw.reviewCount === "number" ? raw.reviewCount : null,
      linkedin: isValidUrl(raw.linkedin) ? normalizeUrl(raw.linkedin) : null,
      facebook: isValidUrl(raw.facebook) ? normalizeUrl(raw.facebook) : null,
      instagram: isValidUrl(raw.instagram) ? normalizeUrl(raw.instagram) : null,
      contactPageUrl: isValidUrl(raw.contactPageUrl) ? normalizeUrl(raw.contactPageUrl) : null,
    },
  };
}

/**
 * In-batch dedupe (domain -> email -> normalized company+city precedence).
 * Used to collapse duplicates within a single scrape/import batch before
 * they ever hit the DB-level unique constraint check.
 */
export function dedupeBatch<T extends { dedupeKey?: string }>(items: T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of items) {
    const key = item.dedupeKey;
    if (key && seen.has(key)) continue;
    if (key) seen.add(key);
    out.push(item);
  }
  return out;
}
