import { isFreeMail } from "../../discovery/identity/matching";

/**
 * Which extracted emails belong to the business, and what kind each is.
 *
 *   GENERAL     info@, contact@, office@ … on the business's own domain
 *   SALES       sales@, quotes@, estimates@ …
 *   SUPPORT     support@, service@, warranty@ …
 *   DEPARTMENT  hr@, careers@, press@, tickets@ … (kept, but not an outreach address)
 *   PERSONAL    a named person on the business's own domain
 *   FREEMAIL    gmail/yahoo/… published on the site (small businesses do this)
 *   EXTERNAL    another organisation's domain — dropped unless the site's structured data declares it
 *
 * A page that lists many addresses (a staff directory: ucfknights.com/staff-directory
 * listed 238) contributes only its general/sales addresses. MX records say a domain
 * accepts mail; they never prove a mailbox exists, so nothing here claims deliverability.
 */

export type EmailCategory = "GENERAL" | "SALES" | "SUPPORT" | "DEPARTMENT" | "PERSONAL" | "FREEMAIL" | "EXTERNAL";

export interface RawEmail {
  email: string;
  method: string;
  sourcePage: string;
  pageTitle?: string | null;
}

export interface AssessedEmail extends RawEmail {
  category: EmailCategory;
  keep: boolean;
  reason: string;
  evidence: { pageTitle: string | null; pageEmailCount: number; domainRelation: "OWN" | "FREEMAIL" | "EXTERNAL"; method: string };
}

export interface EmailAssessment {
  kept: AssessedEmail[];
  dropped: AssessedEmail[];
  /** Pages treated as staff/member directories. */
  directoryPages: string[];
  summary: string;
}

const GENERAL = /^(info|contact|contactus|hello|hi|office|mail|email|enquiries|enquiry|inquiries|inquiry|admin|general|team|reception|frontdesk|main)$/;
const SALES = /^(sales|quote|quotes|estimate|estimates|estimating|orders?|bids?|bidding|newbusiness|business|commercial|residential|projects?)$/;
const SUPPORT = /^(support|service|services|help|helpdesk|customerservice|customercare|care|warranty|warranties|claims?|repairs?)$/;
const DEPARTMENT = /^(hr|careers?|jobs?|recruiting|recruitment|hiring|media|press|pr|news|marketing|billing|accounts?|accounting|ap|ar|invoices?|payables|receivables|tickets?|ticketing|compliance|legal|privacy|webmaster|web|it|investors?|ir|events?|donations?|tours?|sponsorships?|partnerships?|purchasing|procurement|safety|training|membership|communications)$/;

/** More distinct addresses than this on one page marks it as a directory. */
export const DIRECTORY_PAGE_THRESHOLD = 10;
/** At most this many addresses are kept per site. */
export const MAX_EMAILS_PER_SITE = 15;
const MAX_FREEMAIL = 2;

function registrable(host: string): string {
  const parts = host.toLowerCase().replace(/^www\./, "").split(".");
  // Two-part public suffixes (co.uk, com.au, …): keep three labels.
  if (parts.length >= 3 && /^(co|com|org|net|gov|ac|edu)$/.test(parts[parts.length - 2]) && parts[parts.length - 1].length === 2) return parts.slice(-3).join(".");
  return parts.slice(-2).join(".");
}

export function emailCategoryOf(local: string): Exclude<EmailCategory, "FREEMAIL" | "EXTERNAL"> {
  const l = local.toLowerCase().replace(/[._-]/g, "");
  if (GENERAL.test(l)) return "GENERAL";
  if (SALES.test(l)) return "SALES";
  if (SUPPORT.test(l)) return "SUPPORT";
  if (DEPARTMENT.test(l)) return "DEPARTMENT";
  return "PERSONAL";
}

const RANK: Record<EmailCategory, number> = { GENERAL: 0, SALES: 1, SUPPORT: 2, FREEMAIL: 3, PERSONAL: 4, DEPARTMENT: 5, EXTERNAL: 6 };

function label(host: string): string {
  return registrable(host).split(".")[0] ?? "";
}

/**
 * Another domain that is plausibly the same business: its name matches the
 * company name or the site's domain ("abcroofing.com" for site "abcroofing-ar.com",
 * "alphabuilders.example" for "Alpha Builders Ltd").
 */
function associatedDomain(emailDomain: string, siteDomains: string[], companyName: string | null | undefined): boolean {
  const l = label(emailDomain).replace(/[^a-z0-9]/g, "");
  if (l.length < 4) return false;
  const name = (companyName ?? "").toLowerCase().replace(/\b(ltd|llc|inc|co|corp|corporation|company|limited|the)\b/g, "").replace(/[^a-z0-9]/g, "");
  if (name.length >= 4 && (name.includes(l) || l.includes(name))) return true;
  return siteDomains.some((d) => {
    const s = label(d).replace(/[^a-z0-9]/g, "");
    return s.length >= 4 && (s.includes(l) || l.includes(s));
  });
}

const CONTACT_PAGE = /\/(contact|contact-us|about|about-us|impressum|locations?)(\/|$|\.|\?)/i;

export function assessEmails(emails: RawEmail[], siteDomains: (string | null | undefined)[], companyName?: string | null): EmailAssessment {
  const sites = siteDomains.filter((d): d is string => Boolean(d));
  const own = new Set(sites.map(registrable));
  const externalDomains = new Set(emails.map((e) => e.email.split("@")[1]?.toLowerCase() ?? "").filter((d) => d && !own.has(registrable(d)) && !isFreeMail(`x@${d}`)));
  const perPage = new Map<string, number>();
  for (const e of emails) perPage.set(e.sourcePage, (perPage.get(e.sourcePage) ?? 0) + 1);
  const directoryPages = [...perPage.entries()].filter(([, n]) => n > DIRECTORY_PAGE_THRESHOLD).map(([p]) => p);

  const assessed: AssessedEmail[] = emails.map((e) => {
    const [local, dom = ""] = e.email.toLowerCase().split("@");
    const sameBusiness = !own.has(registrable(dom)) && !isFreeMail(e.email) && associatedDomain(dom, sites, companyName);
    const relation: AssessedEmail["evidence"]["domainRelation"] = own.has(registrable(dom)) || sameBusiness ? "OWN" : isFreeMail(e.email) ? "FREEMAIL" : "EXTERNAL";
    const role = emailCategoryOf(local);
    const category: EmailCategory = relation === "OWN" ? role : relation;
    const pageCount = perPage.get(e.sourcePage) ?? 1;
    const onDirectory = pageCount > DIRECTORY_PAGE_THRESHOLD;
    let keep = true;
    let reason = "business email on its own domain";
    if (relation === "EXTERNAL") {
      // The single general inbox on the business's own contact page is the business's, whatever its domain.
      const soleContactInbox = externalDomains.size === 1 && !onDirectory && CONTACT_PAGE.test(e.sourcePage) && (role === "GENERAL" || role === "SALES");
      keep = e.method === "jsonld" || soleContactInbox;
      reason = e.method === "jsonld" ? "other domain, declared in the site's structured data" : soleContactInbox ? "only inbox on the business's contact page (different domain)" : `other organisation's domain (${dom})`;
    } else if (sameBusiness && !onDirectory) {
      reason = `business email on a related domain (${dom} matches the company)`;
    } else if (onDirectory && !(relation === "OWN" && (role === "GENERAL" || role === "SALES"))) {
      keep = false;
      reason = `listed on a directory page with ${pageCount} addresses`;
    } else if (relation === "FREEMAIL") {
      reason = "free-mail address published on the site";
    } else if (role === "DEPARTMENT") {
      reason = "department address (not a general business inbox)";
    } else if (role === "PERSONAL") {
      reason = "named person's address on the business domain";
    }
    return { ...e, category, keep, reason, evidence: { pageTitle: e.pageTitle ?? null, pageEmailCount: pageCount, domainRelation: relation, method: e.method } };
  });

  let kept = assessed.filter((a) => a.keep).sort((a, b) => RANK[a.category] - RANK[b.category]);
  const dropped = assessed.filter((a) => !a.keep);
  const free = kept.filter((a) => a.category === "FREEMAIL");
  if (free.length > MAX_FREEMAIL) {
    for (const f of free.slice(MAX_FREEMAIL)) {
      f.keep = false;
      f.reason = `more than ${MAX_FREEMAIL} free-mail addresses; likely not the business's own`;
      dropped.push(f);
    }
    kept = kept.filter((a) => a.keep);
  }
  if (kept.length > MAX_EMAILS_PER_SITE) {
    for (const x of kept.slice(MAX_EMAILS_PER_SITE)) {
      x.keep = false;
      x.reason = `over the ${MAX_EMAILS_PER_SITE}-address limit per site`;
      dropped.push(x);
    }
    kept = kept.slice(0, MAX_EMAILS_PER_SITE);
  }
  const business = kept.filter((k) => k.category === "GENERAL" || k.category === "SALES" || k.category === "SUPPORT").length;
  const parts = [`${business} business email(s)`];
  const other = kept.length - business;
  if (other) parts.push(`${other} other kept`);
  if (dropped.length) parts.push(`${dropped.length} dropped (${[...new Set(dropped.map((d) => d.category === "EXTERNAL" ? "other domains" : d.reason.startsWith("listed on a directory") ? "staff directory" : "limits"))].join(", ")})`);
  return { kept, dropped, directoryPages, summary: parts.join(", ") };
}

/** 0-100 contact data quality from what the business itself published. */
export function contactQualityScore(x: { emails: { category: EmailCategory }[]; phones: number; contactPage: boolean; whatsapp?: boolean }): number {
  const cats = new Set(x.emails.map((e) => e.category));
  let s = 0;
  if (cats.has("GENERAL") || cats.has("SALES")) s += 50;
  else if (cats.has("SUPPORT") || cats.has("PERSONAL")) s += 40;
  else if (cats.has("FREEMAIL")) s += 30;
  else if (cats.has("DEPARTMENT") || cats.has("EXTERNAL")) s += 15;
  if (x.phones > 0) s += 30;
  if (x.contactPage) s += 10;
  if (x.whatsapp) s += 10;
  return Math.min(100, s);
}
