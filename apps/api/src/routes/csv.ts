import { Router } from "express";
import multer from "multer";
import { parse } from "csv-parse";
import { stringify } from "csv-stringify";
import { eq, and, gt, asc } from "drizzle-orm";
import { db } from "../db/client";
import { leads, campaigns } from "../db/schema";
import { cleanLeadRecord, type RawLeadRecord } from "../lib/cleaning";
import { logger } from "../lib/logger";
import { syncCampaignRunStats } from "../services/campaignRuns";

const log = logger.child({ module: "routes:csv" });
export const csvRouter = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } });

const EXPORT_BATCH_SIZE = 500;

// GET /api/campaigns/:id/export.csv — streamed, never loads the whole
// campaign into memory at once.
csvRouter.get("/campaigns/:id/export.csv", async (req, res) => {
  const campaignId = req.params.id;
  const [campaign] = await db.select().from(campaigns).where(eq(campaigns.id, campaignId));
  if (!campaign) return res.status(404).json({ error: "not found" });

  res.setHeader("Content-Type", "text/csv");
  res.setHeader("Content-Disposition", `attachment; filename="campaign-${campaignId}-leads.csv"`);

  const stringifier = stringify({
    header: true,
    columns: [
      "Company",
      "Contact Name",
      "Website",
      "Email",
      "Phone",
      "Address",
      "Location",
      "Rating",
      "Reviews",
      "LinkedIn",
      "Facebook",
      "Instagram",
      "Opportunity Score",
      "Website Issues",
      "Email Subject",
      "Email Status",
      "Sent At",
    ],
  });
  stringifier.pipe(res);

  let cursor: string | null = null;
  // Keyset pagination by id — safe under concurrent writes, unlike offset.
  // eslint-disable-next-line no-constant-condition
  while (true) {
    const where: ReturnType<typeof eq> = cursor
      ? and(eq(leads.campaignId, campaignId), gt(leads.id, cursor))!
      : eq(leads.campaignId, campaignId);
    const batch: (typeof leads.$inferSelect)[] = await db
      .select()
      .from(leads)
      .where(where)
      .orderBy(asc(leads.id))
      .limit(EXPORT_BATCH_SIZE);
    if (batch.length === 0) break;
    for (const lead of batch) {
      stringifier.write([
        lead.companyName,
        lead.contactName ?? "",
        lead.website ?? "",
        lead.email ?? "",
        lead.phone ?? "",
        lead.address ?? "",
        [lead.city, lead.state].filter(Boolean).join(", "),
        lead.rating ?? "",
        lead.reviewCount ?? "",
        lead.linkedin ?? "",
        lead.facebook ?? "",
        lead.instagram ?? "",
        lead.websiteOpportunityScore ?? "",
        ((lead.websiteIssues as string[] | null) ?? []).join("; "),
        lead.emailSubject ?? "",
        lead.emailStatus,
        lead.emailSentAt ? lead.emailSentAt.toISOString() : "",
      ]);
    }
    cursor = batch[batch.length - 1].id;
    if (batch.length < EXPORT_BATCH_SIZE) break;
  }
  stringifier.end();
});

// Fuzzy header -> field mapping for §15 "map CSV fields intelligently".
const FIELD_ALIASES: Record<string, string[]> = {
  companyName: ["company", "company name", "business name", "name"],
  contactName: ["contact name", "contact", "contact person", "owner", "owner name", "attention", "attn"],
  website: ["website", "site", "url", "web"],
  email: ["email", "e-mail", "business email", "contact email"],
  phone: ["phone", "phone number", "telephone", "tel"],
  address: ["address", "street address", "full address"],
  city: ["city"],
  state: ["state", "province"],
  country: ["country"],
  category: ["category", "industry", "type", "business type"],
  rating: ["rating", "google rating", "stars"],
  reviewCount: ["reviews", "review count", "reviewcount", "number of reviews"],
  linkedin: ["linkedin"],
  facebook: ["facebook"],
  instagram: ["instagram"],
  googleMapsUrl: ["google maps", "google maps url", "maps url", "gmaps"],
};

function mapHeaders(headers: string[]): Record<string, string> {
  const map: Record<string, string> = {};
  const normalized = headers.map((h) => ({ raw: h, norm: h.trim().toLowerCase() }));
  for (const [field, aliases] of Object.entries(FIELD_ALIASES)) {
    const hit = normalized.find((h) => aliases.includes(h.norm));
    if (hit) map[field] = hit.raw;
  }
  return map;
}

// POST /api/campaigns/:id/import-csv (multipart form field "file")
csvRouter.post("/campaigns/:id/import-csv", upload.single("file"), async (req, res) => {
  const campaignId = req.params.id;
  const [campaign] = await db.select().from(campaigns).where(eq(campaigns.id, campaignId));
  if (!campaign) return res.status(404).json({ error: "campaign not found" });
  if (!req.file) return res.status(400).json({ error: "no file uploaded (field name must be 'file')" });

  const records: Record<string, string>[] = await new Promise((resolve, reject) => {
    const out: Record<string, string>[] = [];
    parse(req.file!.buffer, { columns: true, skip_empty_lines: true, trim: true })
      .on("data", (row) => out.push(row))
      .on("end", () => resolve(out))
      .on("error", reject);
  });

  if (records.length === 0) return res.status(400).json({ error: "CSV has no rows" });
  const headerMap = mapHeaders(Object.keys(records[0]));

  let inserted = 0;
  let skippedInvalid = 0;
  let skippedDuplicate = 0;

  for (const row of records) {
    const get = (field: string) => (headerMap[field] ? row[headerMap[field]] : undefined);
    const raw: RawLeadRecord = {
      companyName: get("companyName"),
      contactName: get("contactName"),
      category: get("category"),
      website: get("website"),
      email: get("email"),
      phone: get("phone"),
      address: get("address"),
      city: get("city"),
      state: get("state"),
      country: get("country"),
      googleMapsUrl: get("googleMapsUrl"),
      rating: get("rating") ? parseFloat(get("rating")!) : null,
      reviewCount: get("reviewCount") ? parseInt(get("reviewCount")!, 10) : null,
      linkedin: get("linkedin"),
      facebook: get("facebook"),
      instagram: get("instagram"),
    };

    const cleaned = cleanLeadRecord(raw);
    if (!cleaned.ok || !cleaned.record) {
      skippedInvalid++;
      continue;
    }

    const existing = cleaned.record.domain
      ? await db.select({ id: leads.id }).from(leads).where(eq(leads.domain, cleaned.record.domain)).limit(1)
      : [];
    if (existing.length > 0) {
      skippedDuplicate++;
      continue;
    }

    await db.insert(leads).values({
      campaignId,
      campaignRunId: campaign.currentCampaignRunId,
      ...cleaned.record,
      source: "csv_import",
      scrapeStatus: "SCRAPED",
    }).onConflictDoNothing({ target: [leads.campaignId, leads.domain] });
    inserted++;
  }

  await db
    .update(campaigns)
    .set({ scrapedCount: campaign.scrapedCount + inserted, updatedAt: new Date() })
    .where(eq(campaigns.id, campaignId));
  await syncCampaignRunStats(campaign.currentCampaignRunId);

  log.info({ campaignId, inserted, skippedInvalid, skippedDuplicate }, "CSV import complete");
  res.json({ inserted, skippedInvalid, skippedDuplicate, totalRows: records.length });
});
