import dns from "node:dns";

/**
 * Email classification and validation WITHOUT contacting the mailbox: no
 * SMTP probing, no verification emails. The best status reachable is
 * MX_VALID, which means "the domain accepts mail in principle" — never
 * "this address is deliverable".
 */

export type EmailType = "INFO" | "CONTACT" | "SALES" | "SUPPORT" | "MARKETING" | "GENERAL" | "PERSONAL" | "OTHER";

export type EmailStatus =
  | "UNKNOWN"
  | "SYNTAX_VALID"
  | "DOMAIN_VALID"
  | "MX_VALID"
  | "SMTP_UNCONFIRMED"
  | "INVALID"
  | "DISPOSABLE"
  | "ROLE_BASED";

const ROLE_GROUPS: { type: EmailType; re: RegExp }[] = [
  { type: "INFO", re: /^(info|information)$/ },
  { type: "CONTACT", re: /^(contact|contactus|contact-us|enquiries|enquiry|inquiries|inquiry)$/ },
  { type: "SALES", re: /^(sales|sale|orders?|quotes?|estimates?|bookings?|reservations?|business|bizdev|partnerships?|wholesale)$/ },
  { type: "SUPPORT", re: /^(support|help|helpdesk|service|customerservice|customer\.service|care|customercare)$/ },
  { type: "MARKETING", re: /^(marketing|press|media|pr|news|newsletter|social)$/ },
  { type: "GENERAL", re: /^(hello|hi|office|admin|team|mail|email|general|reception|frontdesk|studio|agency|hr|careers|jobs|accounts?|billing|finance|webmaster)$/ },
];

const DISPOSABLE_DOMAINS = new Set([
  "mailinator.com", "10minutemail.com", "guerrillamail.com", "guerrillamail.net", "sharklasers.com", "tempmail.com",
  "temp-mail.org", "yopmail.com", "trashmail.com", "getnada.com", "dispostable.com", "maildrop.cc", "throwawaymail.com",
  "fakeinbox.com", "mailnesia.com", "mintemail.com", "mohmal.com", "emailondeck.com", "tempinbox.com", "spamgourmet.com",
]);

const SYNTAX_RE = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

export function normalizeEmailAddress(raw: string): string {
  return raw.trim().replace(/^mailto:/i, "").split("?")[0].toLowerCase();
}

export function isSyntaxValid(email: string): boolean {
  if (email.length > 254 || !SYNTAX_RE.test(email)) return false;
  const [local, domain] = email.split("@");
  if (local.length > 64 || local.startsWith(".") || local.endsWith(".") || local.includes("..")) return false;
  return /\.[a-z]{2,}$/i.test(domain);
}

/**
 * Role inbox vs. a named person. A local part that is not a known role but
 * looks like a name (letters, optional dot/underscore/hyphen) is PERSONAL —
 * classified, never generated: addresses are never inferred from names.
 */
export function classifyEmail(email: string): { type: EmailType; roleBased: boolean } {
  const local = email.split("@")[0].toLowerCase().replace(/\+.*$/, "");
  for (const g of ROLE_GROUPS) if (g.re.test(local)) return { type: g.type, roleBased: true };
  if (/^[a-z]{2,}([._-][a-z]{1,})?$/.test(local)) return { type: "PERSONAL", roleBased: false };
  return { type: "OTHER", roleBased: false };
}

export interface DnsResolver {
  resolveMx(domain: string): Promise<{ exchange: string; priority: number }[]>;
  resolveAny(domain: string): Promise<boolean>;
}

const DNS_TIMEOUT_MS = 5_000;

function withTimeout<T>(p: Promise<T>): Promise<T> {
  return Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(Object.assign(new Error("dns timeout"), { code: "ETIMEOUT" })), DNS_TIMEOUT_MS))]);
}

export const systemResolver: DnsResolver = {
  resolveMx: (d) => withTimeout(dns.promises.resolveMx(d)),
  resolveAny: async (d) => {
    try {
      await withTimeout(dns.promises.lookup(d));
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOTFOUND") return false;
      throw err;
    }
  },
};

export interface EmailValidation {
  email: string;
  status: EmailStatus;
  type: EmailType;
  roleBased: boolean;
  checks: {
    syntax: boolean;
    disposable: boolean;
    domainResolves: boolean | null;
    mx: string[] | null;
    error?: string;
  };
  checkedAt: string;
}

const domainCache = new Map<string, { at: number; mx: string[] | null; resolves: boolean | null; error?: string }>();
const CACHE_MS = 60 * 60 * 1000;

async function domainFacts(domain: string, resolver: DnsResolver) {
  const hit = domainCache.get(domain);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit;
  let mx: string[] | null = null;
  let resolves: boolean | null = null;
  let error: string | undefined;
  try {
    const records = await resolver.resolveMx(domain);
    mx = records.sort((a, b) => a.priority - b.priority).map((r) => r.exchange).filter(Boolean);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOTFOUND" || code === "ENODATA") mx = [];
    else error = `mx lookup failed: ${code ?? (err as Error).message}`;
  }
  try {
    resolves = (mx?.length ?? 0) > 0 ? true : await resolver.resolveAny(domain);
  } catch (err) {
    error = error ?? `lookup failed: ${(err as NodeJS.ErrnoException).code ?? (err as Error).message}`;
  }
  const facts = { at: Date.now(), mx, resolves, error };
  domainCache.set(domain, facts);
  return facts;
}

export async function validateEmail(raw: string, resolver: DnsResolver = systemResolver): Promise<EmailValidation> {
  const email = normalizeEmailAddress(raw);
  const { type, roleBased } = classifyEmail(email);
  const checkedAt = new Date().toISOString();
  const syntax = isSyntaxValid(email);
  if (!syntax) {
    return { email, status: "INVALID", type, roleBased, checks: { syntax, disposable: false, domainResolves: null, mx: null }, checkedAt };
  }
  const domain = email.split("@")[1];
  const disposable = DISPOSABLE_DOMAINS.has(domain);
  if (disposable) {
    return { email, status: "DISPOSABLE", type, roleBased, checks: { syntax, disposable, domainResolves: null, mx: null }, checkedAt };
  }
  const facts = await domainFacts(domain, resolver);
  let status: EmailStatus;
  if (facts.mx && facts.mx.length > 0) status = "MX_VALID";
  else if (facts.resolves === true) status = "DOMAIN_VALID"; // domain exists but publishes no MX
  else if (facts.resolves === false) status = "INVALID";
  else status = "SYNTAX_VALID"; // DNS could not be checked
  return {
    email,
    status,
    type,
    roleBased,
    checks: { syntax, disposable, domainResolves: facts.resolves, mx: facts.mx, ...(facts.error ? { error: facts.error } : {}) },
    checkedAt,
  };
}

/** Higher is better; used to pick the primary address. */
export const EMAIL_STATUS_RANK: Record<EmailStatus, number> = {
  MX_VALID: 6,
  SMTP_UNCONFIRMED: 6,
  ROLE_BASED: 5,
  DOMAIN_VALID: 4,
  SYNTAX_VALID: 3,
  UNKNOWN: 2,
  DISPOSABLE: 1,
  INVALID: 0,
};

export function clearEmailDomainCache() {
  domainCache.clear();
}
