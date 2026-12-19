import { z } from "zod";

const optionalText = (max: number) =>
  z.preprocess((value) => (typeof value === "string" && value.trim() === "" ? undefined : value), z.string().max(max).nullable().optional());

const optionalEmail = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
  z.string().email().max(320).optional()
);

const optionalHttpUrl = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
  z.string().url().regex(/^https?:\/\//i, "URL must start with http:// or https://").max(500).optional()
);

export const outreachStrategySchema = z.enum([
  "auto",
  "website_redesign",
  "conversion_optimization",
  "website_modernization",
  "mobile_ux",
  "performance",
  "technical_issues",
  "custom",
]);

export const emailDetailLevelSchema = z.enum(["concise", "standard", "detailed"]);
export const emailToneSchema = z.enum(["professional", "consultative", "friendly_professional", "direct", "custom"]);

export const discoveryModeSchema = z.enum(["apify", "search_capture", "lead_database"]);
export type DiscoveryMode = z.infer<typeof discoveryModeSchema>;

/** Body of POST /api/discovery/captures, sent by the Chrome extension. */
export const searchCaptureSchema = z.object({
  campaignId: z.string().min(1),
  pageUrl: z.string().url().max(4000),
  query: z.string().max(500).optional(),
  html: z.string().min(1).max(6_000_000),
  capturedAt: z.string().datetime().optional(),
});
export type SearchCaptureInput = z.infer<typeof searchCaptureSchema>;

export const createCampaignSchema = z.object({
  name: z.string().min(1).max(200),
  description: z.string().max(2000).nullable().optional(),
  industry: z.string().min(1).max(200),
  location: z.string().min(1).max(200),
  searchKeywords: z.array(z.string().min(1).max(120)).max(25).optional(),
  targetLeadCount: z.number().int().min(1).max(50000),
  emailSubjectTemplate: z.string().max(300).nullable().optional(),
  emailBodyTemplate: z.string().max(5000).nullable().optional(),
  senderName: z.string().max(200).nullable().optional(),
  outreachStrategy: outreachStrategySchema.default("website_redesign"),
  customPitch: z.string().max(1000).nullable().optional(),
  emailDetailLevel: emailDetailLevelSchema.default("detailed"),
  emailTone: emailToneSchema.default("consultative"),
  customTone: z.string().max(500).nullable().optional(),
  scraperConfigId: z.string().min(1).nullable().optional(),
  scraperConfigIds: z.array(z.string().min(1)).max(20).optional(),
  leadLimitMode: z.enum(["total_campaign", "limit_per_scraper"]).default("total_campaign"),
  // "apify": legacy Apify actor scraping. "search_capture": leads come from
  // Google result pages captured with the Chrome extension, then the custom
  // website crawler enriches them.
  discoveryMode: discoveryModeSchema.default("apify"),
  requireWebsite: z.boolean().default(true),
  // Outreach channels. Adding leads never sends; WhatsApp drafts always need approval.
  channel: z.enum(["EMAIL", "WHATSAPP", "MULTI_CHANNEL"]).default("EMAIL"),
  requireApproval: z.boolean().default(false),
  whatsappAccountId: z.string().min(1).max(64).nullable().optional(),
  outreachProfileId: z.string().min(1).max(64).nullable().optional(),
});
export type CreateCampaignInput = z.infer<typeof createCampaignSchema>;

export const updateCampaignSchema = createCampaignSchema.partial();
export type UpdateCampaignInput = z.infer<typeof updateCampaignSchema>;

export const upsertOutreachProfileSchema = z.object({
  fullName: z.string().min(1).max(200),
  jobTitle: optionalText(200),
  companyName: optionalText(200),
  senderEmail: optionalEmail,
  replyToEmail: optionalEmail,
  phone: optionalText(80),
  portfolioUrl: optionalHttpUrl,
  companyWebsiteUrl: optionalHttpUrl,
  githubUrl: optionalHttpUrl,
  linkedinUrl: optionalHttpUrl,
  behanceUrl: optionalHttpUrl,
  dribbbleUrl: optionalHttpUrl,
  bookingUrl: optionalHttpUrl,
  location: optionalText(200),
  bio: optionalText(1200),
  defaultCta: optionalText(500),
  signature: optionalText(2000),
  physicalAddress: optionalText(500),
});
export type UpsertOutreachProfileInput = z.infer<typeof upsertOutreachProfileSchema>;

export const leadFilterSchema = z.object({
  location: z.string().optional(),
  industry: z.string().optional(),
  minOpportunityScore: z.coerce.number().int().min(1).max(10).optional(),
  minRating: z.coerce.number().min(0).max(5).optional(),
  hasEmail: z.enum(["true", "false"]).optional(),
  emailStatus: z.string().optional(),
  emailStatuses: z.string().optional(),
  qualificationStatus: z.string().optional(),
  search: z.string().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});
export type LeadFilterInput = z.infer<typeof leadFilterSchema>;

export const globalLeadFilterSchema = z.object({
  campaignId: z.string().optional(),
  qualificationStatus: z.string().optional(),
  emailStatus: z.string().optional(),
  emailStatuses: z.string().optional(),
  hasEmail: z.enum(["true", "false"]).optional(),
  minRating: z.coerce.number().min(0).max(5).optional(),
  minOpportunityScore: z.coerce.number().int().min(1).max(10).optional(),
  location: z.string().optional(),
  search: z.string().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});
export type GlobalLeadFilterInput = z.infer<typeof globalLeadFilterSchema>;

export const aiProviderNameSchema = z.enum(["OPENAI", "ANTHROPIC", "GOOGLE"]);
export type AIProviderNameInput = z.infer<typeof aiProviderNameSchema>;

export const upsertAIProviderSchema = z.object({
  provider: aiProviderNameSchema,
  /** Omit when editing to keep the stored key unchanged. */
  apiKey: z.string().min(8).max(400).optional(),
  model: z.string().min(1).max(200),
  /** Anthropic identity-linked keys need the workspace they act in. */
  workspaceId: z.string().max(200).optional(),
});
export type UpsertAIProviderInput = z.infer<typeof upsertAIProviderSchema>;

export const fetchAIModelsSchema = z.object({
  provider: aiProviderNameSchema,
  /** Use a not-yet-saved key, else the stored one for that provider is used. */
  apiKey: z.string().min(8).max(400).optional(),
});
export type FetchAIModelsInput = z.infer<typeof fetchAIModelsSchema>;

export const importCsvMappingSchema = z.object({
  companyName: z.string().optional(),
  website: z.string().optional(),
  email: z.string().optional(),
  phone: z.string().optional(),
  address: z.string().optional(),
  city: z.string().optional(),
  state: z.string().optional(),
  country: z.string().optional(),
  category: z.string().optional(),
});
export type ImportCsvMapping = z.infer<typeof importCsvMappingSchema>;
