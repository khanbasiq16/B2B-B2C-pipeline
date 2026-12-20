import { and, asc, desc, eq, gte, ilike, inArray, isNotNull, isNull, lte, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { businessLeads, discoveryResults, leads } from "../../db/schema";

/** Fully qualified business_leads.id for correlated subqueries (drizzle renders bare "id" in select lists). */
const BL_ID = sql.raw('"business_leads"."id"');

/** Filters shared by the lead list, select-all-matching, add-to-campaign and export. */
export const leadFilterSchema = z.object({
  search: z.string().trim().max(200).optional(),
  industry: z.string().trim().max(200).optional(),
  country: z.string().trim().max(100).optional(),
  city: z.string().trim().max(100).optional(),
  source: z.string().trim().max(100).optional(),
  jobId: z.string().trim().max(100).optional(),
  /** With jobId: also show results the job's relevance filter kept out. */
  includeFiltered: z.enum(["true", "false"]).optional(),
  minScore: z.coerce.number().int().min(0).max(100).optional(),
  maxScore: z.coerce.number().int().min(0).max(100).optional(),
  quality: z.enum(["EXCELLENT", "GOOD", "AVERAGE", "LOW"]).optional(),
  emailStatus: z.string().trim().max(40).optional(),
  hasEmail: z.enum(["true", "false"]).optional(),
  hasPhone: z.enum(["true", "false"]).optional(),
  hasWebsite: z.enum(["true", "false"]).optional(),
  /** A WhatsApp number the business published (wa.me link). */
  hasWhatsapp: z.enum(["true", "false"]).optional(),
  /** Exact-ish business category (category, industry or AI classification). */
  category: z.string().trim().max(200).optional(),
  /** Rule-based business type from qualification. */
  businessType: z.enum(["CONTRACTOR", "SUPPLIER", "MANUFACTURER", "RELATED", "UNRELATED"]).optional(),
  /** With jobId: only results with this qualification status. */
  leadStatus: z.enum(["QUALIFIED", "REJECTED", "NEEDS_REVIEW", "PARTIALLY_ENRICHED", "CONTACT_MISSING", "CRAWL_FAILED"]).optional(),
  status: z.enum(["NEW", "REVIEWED", "REJECTED", "DO_NOT_CONTACT"]).optional(),
  inCampaign: z.enum(["true", "false"]).optional(),
  excludeDuplicates: z.enum(["true", "false"]).optional(),
});
export type LeadFilter = z.infer<typeof leadFilterSchema>;

export const listSchema = leadFilterSchema.extend({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
  sort: z.enum(["newest", "oldest", "score", "company"]).default("newest"),
});

const yes = (v?: string) => v === "true";
const no = (v?: string) => v === "false";

export function leadFilterWhere(f: LeadFilter): SQL | undefined {
  const c: (SQL | undefined)[] = [];
  if (f.search) {
    const q = `%${f.search.replace(/[%_]/g, "\\$&")}%`;
    c.push(or(ilike(businessLeads.companyName, q), ilike(businessLeads.domain, q), ilike(businessLeads.email, q)));
  }
  if (f.industry) {
    const q = `%${f.industry}%`;
    c.push(or(ilike(businessLeads.industry, q), ilike(businessLeads.category, q)));
  }
  if (f.country) c.push(or(eq(businessLeads.countryCode, f.country.toUpperCase()), ilike(businessLeads.country, f.country)));
  if (f.city) c.push(ilike(businessLeads.city, f.city));
  if (f.minScore !== undefined) c.push(gte(businessLeads.leadScore, f.minScore));
  if (f.maxScore !== undefined) c.push(lte(businessLeads.leadScore, f.maxScore));
  if (f.quality) c.push(eq(businessLeads.quality, f.quality));
  if (f.emailStatus) c.push(eq(businessLeads.emailStatus, f.emailStatus));
  if (yes(f.hasEmail)) c.push(isNotNull(businessLeads.email));
  if (no(f.hasEmail)) c.push(isNull(businessLeads.email));
  if (yes(f.hasPhone)) c.push(isNotNull(businessLeads.phone));
  if (no(f.hasPhone)) c.push(isNull(businessLeads.phone));
  if (yes(f.hasWebsite)) c.push(isNotNull(businessLeads.website));
  if (no(f.hasWebsite)) c.push(isNull(businessLeads.website));
  if (yes(f.hasWhatsapp)) c.push(isNotNull(businessLeads.whatsapp));
  if (no(f.hasWhatsapp)) c.push(isNull(businessLeads.whatsapp));
  if (f.category) {
    const q = `%${f.category.replace(/[%_]/g, "\\$&")}%`;
    c.push(or(ilike(businessLeads.category, q), ilike(businessLeads.industry, q), sql`${businessLeads.aiClassification}->>'category' ilike ${q}`));
  }
  if (f.status) c.push(eq(businessLeads.status, f.status));
  if (f.businessType) c.push(sql`${businessLeads.classification}->>'category' = ${f.businessType}`);
  if (yes(f.excludeDuplicates)) c.push(isNull(businessLeads.duplicateOfId));
  if (f.source || f.jobId) {
    c.push(
      sql`exists (select 1 from ${discoveryResults} r where r.business_lead_id = ${BL_ID}${f.source ? sql` and r.source_id = ${f.source}` : sql``}${f.jobId ? sql` and r.job_id = ${f.jobId}` : sql``}${
        f.jobId && f.leadStatus ? sql` and r.lead_status = ${f.leadStatus}` : sql``
      }${
        // Same rule as the job's lead count: everything except REJECTED; old results by relevance threshold.
        f.jobId && !yes(f.includeFiltered) && !f.leadStatus
          ? sql` and ((select j.min_relevance from discovery_jobs j where j.id = r.job_id) = 0 or (case when r.lead_status is not null then r.lead_status <> 'REJECTED' else (r.relevance is null or r.relevance >= (select j.min_relevance from discovery_jobs j where j.id = r.job_id)) end))`
          : sql``
      })`
    );
  }
  if (yes(f.inCampaign)) c.push(sql`exists (select 1 from ${leads} l where l.business_lead_id = ${BL_ID})`);
  if (no(f.inCampaign)) c.push(sql`not exists (select 1 from ${leads} l where l.business_lead_id = ${BL_ID})`);
  const defined = c.filter((x): x is SQL => Boolean(x));
  return defined.length ? and(...defined) : undefined;
}

export function leadOrder(sort: string) {
  switch (sort) {
    case "oldest":
      return [asc(businessLeads.createdAt)];
    case "score":
      return [sql`${businessLeads.leadScore} desc nulls last`, desc(businessLeads.createdAt)];
    case "company":
      return [asc(businessLeads.normalizedName)];
    default:
      return [desc(businessLeads.createdAt)];
  }
}

export { inArray };
