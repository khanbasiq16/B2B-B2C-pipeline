import type { leads } from "../../../db/schema";
import type { CrawlResult } from "./websiteCrawler";

type Lead = typeof leads.$inferSelect;

/** Lead columns to fill from a crawl. Existing values are never overwritten, except
 * a search-derived company name, which was only a guess from a result title. */
export function leadUpdateFromCrawl(lead: Lead, r: CrawlResult): Partial<typeof leads.$inferInsert> {
  const update: Partial<typeof leads.$inferInsert> = {};
  if (!lead.email && r.primaryEmail) update.email = r.primaryEmail;
  if (!lead.phone && r.primaryPhone) update.phone = r.primaryPhone;
  if (!lead.facebook && r.social.facebook) update.facebook = r.social.facebook;
  if (!lead.instagram && r.social.instagram) update.instagram = r.social.instagram;
  if (!lead.linkedin && r.social.linkedin) update.linkedin = r.social.linkedin;
  if (!lead.contactPageUrl && r.contactPageUrl) update.contactPageUrl = r.contactPageUrl;
  if (!lead.address && r.address?.street) update.address = r.address.street;
  if (!lead.city && r.address?.city) update.city = r.address.city;
  if (!lead.state && r.address?.state) update.state = r.address.state;
  if (!lead.country && r.address?.country) update.country = r.address.country;
  if (lead.source === "google_search" && r.businessName && r.businessName !== lead.companyName) {
    update.companyName = r.businessName;
  }
  return update;
}
