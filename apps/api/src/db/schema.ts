import {
  pgTable,
  pgEnum,
  text,
  integer,
  boolean,
  timestamp,
  doublePrecision,
  jsonb,
  uniqueIndex,
  index,
  primaryKey,
  bigserial,
} from "drizzle-orm/pg-core";
import { relations } from "drizzle-orm";
import { createId } from "@paralleldrive/cuid2";

// ---------------------------------------------------------------------------
// Enums (kept in exact lockstep with packages/shared/src/enums.ts)
// ---------------------------------------------------------------------------

export const scrapeStatusEnum = pgEnum("scrape_status", [
  "PENDING",
  "SCRAPED",
  "FAILED",
]);

export const qualificationStatusEnum = pgEnum("qualification_status", [
  "PENDING",
  "ANALYZING",
  "QUALIFIED",
  "DISQUALIFIED",
  "FAILED",
]);

export const emailStatusEnum = pgEnum("email_status", [
  "NOT_READY",
  "READY",
  "QUEUED",
  "SENDING",
  "SENT",
  "FAILED",
  "REPLIED",
  "UNSUBSCRIBED",
]);

export const campaignStatusEnum = pgEnum("campaign_status", [
  "DRAFT",
  "SCRAPING",
  "ENRICHING",
  "QUALIFYING",
  "GENERATING_EMAILS",
  "SENDING",
  "PAUSED",
  "COMPLETED",
  "COMPLETED_WITH_WARNINGS",
  "FAILED",
]);

export const emailEventTypeEnum = pgEnum("email_event_type", [
  "SENT",
  "TEST_SEND",
  "OPENED",
  "CLICKED",
  "BOUNCED",
  "COMPLAINED",
  "REPLIED",
  "UNSUBSCRIBED",
  "FAILED",
]);

export const aiProviderEnum = pgEnum("ai_provider", [
  "OPENAI", "ANTHROPIC", "GOOGLE", "DEEPSEEK", "GROQ",
  "OPENROUTER", "TOGETHER", "MISTRAL", "XAI", "OLLAMA", "OPENAI_COMPATIBLE",
]);

export const aiModelAvailabilityEnum = pgEnum("ai_model_availability", [
  "AVAILABLE", "NOT_TESTED", "INVALID_KEY", "MODEL_UNAVAILABLE",
  "BILLING_REQUIRED", "RATE_LIMITED", "OFFLINE", "ERROR",
]);

export const aiFeatureKeyEnum = pgEnum("ai_feature_key", [
  "LEAD_ANALYSIS", "LEAD_QUALIFICATION", "EMAIL_GENERATION", "LEAD_SCORING", "GENERAL_AI",
]);

export const mcpTransportEnum = pgEnum("mcp_transport", ["HTTP", "STREAMABLE_HTTP", "SSE", "STDIO"]);

export const mcpApprovalModeEnum = pgEnum("mcp_approval_mode", ["AUTO", "REQUIRE_APPROVAL", "DISABLED"]);

export const aiProviderStatusEnum = pgEnum("ai_provider_status", [
  "NOT_TESTED",
  "CONNECTED",
  "AUTH_ERROR",
  "INSUFFICIENT_CREDITS",
  "MODEL_NOT_FOUND",
  "RATE_LIMIT",
  "WORKSPACE_ERROR",
  "CONFIG_REQUIRED",
  "PERMISSION_ERROR",
  "ERROR",
]);

export const aiFeatureEnum = pgEnum("ai_feature", [
  "LEAD_QUALIFICATION",
  "EMAIL_GENERATION",
  "CONNECTION_TEST",
  "LEAD_ANALYSIS",
  "LEAD_SCORING",
  "GENERAL_AI",
]);

/**
 * Which pipeline stage a lead failed at. Without this, an AI generation failure
 * and an SMTP delivery failure are indistinguishable in the dashboard.
 */
export const leadFailureStageEnum = pgEnum("lead_failure_stage", [
  "SCRAPING_FAILED",
  "EMAIL_DISCOVERY_FAILED",
  "AI_ANALYSIS_FAILED",
  "AI_EMAIL_GENERATION_FAILED",
  // The AI call succeeded but the draft failed our deterministic safety
  // checks (sender greeted as recipient, placeholder text, AI-written
  // signature, etc.) twice in a row. Distinct from AI_EMAIL_GENERATION_FAILED
  // because the provider is fine — the content just isn't safe to send.
  "EMAIL_VALIDATION_FAILED",
  "SMTP_SEND_FAILED",
]);

// ---------------------------------------------------------------------------
// Tables
// ---------------------------------------------------------------------------

export const campaigns = pgTable(
  "campaigns",
  {
    id: text("id").primaryKey().$defaultFn(() => createId()),
    name: text("name").notNull(),
    description: text("description"),
    industry: text("industry").notNull(),
    location: text("location").notNull(),
    searchKeywords: jsonb("search_keywords").$type<string[]>(),
    emailSubjectTemplate: text("email_subject_template"),
    emailBodyTemplate: text("email_body_template"),
    senderName: text("sender_name"),
    outreachStrategy: text("outreach_strategy").notNull().default("website_redesign"),
    customPitch: text("custom_pitch"),
    emailDetailLevel: text("email_detail_level").notNull().default("detailed"),
    emailTone: text("email_tone").notNull().default("consultative"),
    customTone: text("custom_tone"),
    targetLeadCount: integer("target_lead_count").notNull(),
    scrapedCount: integer("scraped_count").notNull().default(0),
    qualifiedCount: integer("qualified_count").notNull().default(0),
    emailReadyCount: integer("email_ready_count").notNull().default(0),
    emailsSent: integer("emails_sent").notNull().default(0),
    emailsFailed: integer("emails_failed").notNull().default(0),
    replies: integer("replies").notNull().default(0),
    unsubscribed: integer("unsubscribed").notNull().default(0),
    status: campaignStatusEnum("status").notNull().default("DRAFT"),
    testMode: boolean("test_mode").notNull().default(false),

    apifyRunId: text("apify_run_id"),
    apifyDatasetId: text("apify_dataset_id"),
    apifyStatus: text("apify_status"),
    scraperConfigId: text("scraper_config_id"),
    scraperConfigIds: jsonb("scraper_config_ids").$type<string[]>(),
    leadLimitMode: text("lead_limit_mode").notNull().default("total_campaign"),
    // "apify" (legacy actor scraping) or "search_capture" (Chrome-extension
    // search captures + custom website crawler).
    discoveryMode: text("discovery_mode").notNull().default("apify"),
    requireWebsite: boolean("require_website").notNull().default(true),
    // Audit trail for switching a campaign from TEST to LIVE sending.
    liveEnabledAt: timestamp("live_enabled_at", { withTimezone: true }),
    liveEnabledBy: text("live_enabled_by"),
    sourceProvider: text("source_provider"),
    sourceScraper: text("source_scraper"),
    sourceActorId: text("source_actor_id"),
    scrapeIngestCursor: integer("scrape_ingest_cursor").notNull().default(0),
    scrapeTopUpAttempts: integer("scrape_top_up_attempts").notNull().default(0),
    lastScrapeUniqueCount: integer("last_scrape_unique_count").notNull().default(0),
    currentCampaignRunId: text("current_campaign_run_id"),
    /** EMAIL | WHATSAPP | MULTI_CHANNEL */
    channel: text("channel").notNull().default("EMAIL"),
    /** Generated messages wait for human approval before they are sent. */
    requireApproval: boolean("require_approval").notNull().default(false),
    whatsappAccountId: text("whatsapp_account_id"),
    outreachProfileId: text("outreach_profile_id"),

    lastError: text("last_error"),

    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => ({
    statusIdx: index("campaigns_status_idx").on(table.status),
  })
);

export const campaignRuns = pgTable(
  "campaign_runs",
  {
    id: text("id").primaryKey().$defaultFn(() => createId()),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaigns.id, { onDelete: "cascade" }),
    runNumber: integer("run_number").notNull(),
    runUid: text("run_uid").notNull(),
    status: campaignStatusEnum("status").notNull().default("DRAFT"),
    configSnapshot: jsonb("config_snapshot").$type<Record<string, unknown>>().notNull().default({}),
    leadsRequested: integer("leads_requested").notNull().default(0),
    leadsFound: integer("leads_found").notNull().default(0),
    validEmails: integer("valid_emails").notNull().default(0),
    emailsSent: integer("emails_sent").notNull().default(0),
    emailsFailed: integer("emails_failed").notNull().default(0),
    emailsBounced: integer("emails_bounced").notNull().default(0),
    replies: integer("replies").notNull().default(0),
    startedAt: timestamp("started_at"),
    completedAt: timestamp("completed_at"),
    lastError: text("last_error"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => ({
    campaignIdx: index("campaign_runs_campaign_idx").on(table.campaignId),
    statusIdx: index("campaign_runs_status_idx").on(table.status),
    runUidUnique: uniqueIndex("campaign_runs_run_uid_unique").on(table.runUid),
    campaignRunNumberUnique: uniqueIndex("campaign_runs_campaign_number_unique").on(table.campaignId, table.runNumber),
  })
);

export const leads = pgTable(
  "leads",
  {
    id: text("id").primaryKey().$defaultFn(() => createId()),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaigns.id, { onDelete: "cascade" }),
    campaignRunId: text("campaign_run_id").references(() => campaignRuns.id, { onDelete: "set null" }),

    companyName: text("company_name").notNull(),
    // Verified individual contact at the lead's company (e.g. "Sady"), never
    // inferred/guessed — only set from a scraped/imported field that is
    // actually a person's name. Null is the common case; greeting resolution
    // falls back to the company name when this is absent.
    contactName: text("contact_name"),
    category: text("category"),
    website: text("website"),
    domain: text("domain"),
    email: text("email"),
    phone: text("phone"),
    address: text("address"),
    city: text("city"),
    state: text("state"),
    country: text("country"),
    googleMapsUrl: text("google_maps_url"),
    rating: doublePrecision("rating"),
    reviewCount: integer("review_count"),
    linkedin: text("linkedin"),
    facebook: text("facebook"),
    instagram: text("instagram"),
    contactPageUrl: text("contact_page_url"),
    source: text("source").notNull().default("apify"),
    sourceProvider: text("source_provider"),
    sourceScraper: text("source_scraper"),
    sourceActorId: text("source_actor_id"),
    sourceRunId: text("source_run_id"),
    leadSources: jsonb("lead_sources").$type<
      {
        scraperConfigId: string | null;
        scraperName: string;
        provider: string;
        actorId: string;
        runId: string | null;
        discoveredAt: string;
      }[]
    >(),

    scrapeStatus: scrapeStatusEnum("scrape_status").notNull().default("PENDING"),
    qualificationStatus: qualificationStatusEnum("qualification_status")
      .notNull()
      .default("PENDING"),
    emailDiscoveryStatus: text("email_discovery_status")
      .notNull()
      .default("PENDING")
      .$type<"PENDING" | "IN_PROGRESS" | "COMPLETED" | "FAILED">(),
    emailDiscoveryCompletedAt: timestamp("email_discovery_completed_at", { withTimezone: true }),
    emailDiscoveryError: text("email_discovery_error"),
    emailGenerationStatus: text("email_generation_status")
      .notNull()
      .default("PENDING")
      .$type<"PENDING" | "IN_PROGRESS" | "COMPLETED" | "FAILED">(),
    emailGenerationError: text("email_generation_error"),
    pipelineCurrentStage: text("pipeline_current_stage").$type<
      "SCRAPING" | "QUALIFICATION" | "EMAIL_DISCOVERY" | "EMAIL_GENERATION" | "EMAIL_DELIVERY" | null
    >(),
    websiteOpportunityScore: integer("website_opportunity_score"),
    websiteIssues: jsonb("website_issues").$type<string[]>(),
    websiteAnalysis: jsonb("website_analysis").$type<Record<string, unknown>>(),

    emailStatus: emailStatusEnum("email_status").notNull().default("NOT_READY"),
    emailSubject: text("email_subject"),
    emailBody: text("email_body"),
    emailPlainTextBody: text("email_plain_text_body"),
    emailHtmlBody: text("email_html_body"),
    pitchType: text("pitch_type"),
    primaryOpportunity: text("primary_opportunity"),
    secondaryOpportunity: text("secondary_opportunity"),
    emailVariant: text("email_variant"),
    aiModel: text("ai_model"),
    emailGeneratedAt: timestamp("email_generated_at"),
    generationMetadata: jsonb("generation_metadata").$type<Record<string, unknown>>(),
    emailSentAt: timestamp("email_sent_at"),
    emailError: text("email_error"),
    emailErrorCode: text("email_error_code"),
    smtpResponse: text("smtp_response"),
    emailFailedAt: timestamp("email_failed_at"),
    emailOpenedAt: timestamp("email_opened_at"),
    emailClickedAt: timestamp("email_clicked_at"),
    emailRepliedAt: timestamp("email_replied_at"),

    // Legacy column retained for old rows; new sends are always real SMTP sends.
    isTestSend: boolean("is_test_send").notNull().default(false),

    unsubscribeStatus: boolean("unsubscribe_status").notNull().default(false),
    blocked: boolean("blocked").notNull().default(false),

    retryCount: integer("retry_count").notNull().default(0),
    lastError: text("last_error"),
    failureStage: leadFailureStageEnum("failure_stage"),
    // Set when entity resolution decided this lead is the same business as another.
    duplicateOfLeadId: text("duplicate_of_lead_id"),
    // Set when this campaign lead was added from the Lead Database.
    businessLeadId: text("business_lead_id"),
    /** WhatsApp number published by the business (copied from the Lead Database). Never assumed from `phone`. */
    whatsapp: text("whatsapp"),
    /** Human review of the generated email when the campaign requires approval: PENDING | APPROVED | REJECTED. */
    emailReview: text("email_review"),
    emailReviewedAt: timestamp("email_reviewed_at", { withTimezone: true }),
    emailReviewedBy: text("email_reviewed_by"),

    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => ({
    campaignBusinessLeadUnique: uniqueIndex("leads_campaign_business_lead_unique").on(table.campaignId, table.businessLeadId),
    campaignDomainUnique: uniqueIndex("leads_campaign_domain_unique").on(
      table.campaignId,
      table.domain
    ),
    campaignIdx: index("leads_campaign_idx").on(table.campaignId),
    campaignRunIdx: index("leads_campaign_run_idx").on(table.campaignRunId),
    emailIdx: index("leads_email_idx").on(table.email),
    domainIdx: index("leads_domain_idx").on(table.domain),
    qualificationIdx: index("leads_qualification_idx").on(table.qualificationStatus),
    emailDiscoveryStatusIdx: index("leads_email_discovery_status_idx").on(table.emailDiscoveryStatus),
    emailGenerationStatusIdx: index("leads_email_generation_status_idx").on(table.emailGenerationStatus),
    emailStatusIdx: index("leads_email_status_idx").on(table.emailStatus),
    scoreIdx: index("leads_score_idx").on(table.websiteOpportunityScore),
  })
);

export const suppressionEntries = pgTable(
  "suppression_entries",
  {
    id: text("id").primaryKey().$defaultFn(() => createId()),
    email: text("email"),
    domain: text("domain"),
    reason: text("reason").notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => ({
    emailIdx: index("suppression_email_idx").on(table.email),
    domainIdx: index("suppression_domain_idx").on(table.domain),
  })
);

export const outreachProfiles = pgTable("outreach_profiles", {
  id: text("id").primaryKey().$defaultFn(() => createId()),
  fullName: text("full_name").notNull(),
  jobTitle: text("job_title"),
  companyName: text("company_name"),
  senderEmail: text("sender_email"),
  replyToEmail: text("reply_to_email"),
  phone: text("phone"),
  portfolioUrl: text("portfolio_url"),
  companyWebsiteUrl: text("company_website_url"),
  githubUrl: text("github_url"),
  linkedinUrl: text("linkedin_url"),
  behanceUrl: text("behance_url"),
  dribbbleUrl: text("dribbble_url"),
  bookingUrl: text("booking_url"),
  location: text("location"),
  bio: text("bio"),
  defaultCta: text("default_cta"),
  signature: text("signature"),
  physicalAddress: text("physical_address"),
  /** AI outreach profile (one per product/service). */
  label: text("label"),
  whatWeDo: text("what_we_do"),
  servicesOffered: text("services_offered"),
  idealCustomer: text("ideal_customer"),
  targetIndustries: jsonb("target_industries").$type<string[]>().notNull().default([]),
  valueProposition: text("value_proposition"),
  preferredTone: text("preferred_tone").notNull().default("professional"),
  messageLength: text("message_length").notNull().default("short"),
  whatsappIntro: text("whatsapp_intro"),
  isDefault: boolean("is_default").notNull().default(false),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const scraperConfigs = pgTable(
  "scraper_configs",
  {
    id: text("id").primaryKey().$defaultFn(() => createId()),
    name: text("name").notNull(),
    provider: text("provider").notNull().default("apify"),
    actorId: text("actor_id").notNull(),
    actorType: text("actor_type").notNull().default("custom"),
    description: text("description"),
    apiTokenEncrypted: text("api_token_encrypted"),
    isActive: boolean("is_active").notNull().default(false),
    status: text("status").notNull().default("Not Tested"),
    capabilities: jsonb("capabilities").$type<string[]>().notNull().default([]),
    inputSchemaJson: jsonb("input_schema_json").$type<Record<string, unknown>>().notNull().default({}),
    outputMappingJson: jsonb("output_mapping_json").$type<Record<string, string>>().notNull().default({}),
    lastTestedAt: timestamp("last_tested_at"),
    lastError: text("last_error"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => ({
    activeIdx: index("scraper_configs_active_idx").on(table.isActive),
    providerIdx: index("scraper_configs_provider_idx").on(table.provider),
  })
);

export const campaignScraperRuns = pgTable(
  "campaign_scraper_runs",
  {
    id: text("id").primaryKey().$defaultFn(() => createId()),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaigns.id, { onDelete: "cascade" }),
    campaignRunId: text("campaign_run_id").references(() => campaignRuns.id, { onDelete: "cascade" }),
    scraperConfigId: text("scraper_config_id"),
    scraperName: text("scraper_name").notNull(),
    provider: text("provider").notNull().default("apify"),
    actorId: text("actor_id").notNull(),
    status: text("status").notNull().default("PENDING"),
    runId: text("run_id"),
    datasetId: text("dataset_id"),
    apifyStatus: text("apify_status"),
    inputJson: jsonb("input_json").$type<Record<string, unknown>>(),
    ingestCursor: integer("ingest_cursor").notNull().default(0),
    ingestCompleted: boolean("ingest_completed").notNull().default(false),
    leadsReturned: integer("leads_returned").notNull().default(0),
    uniqueLeadsAdded: integer("unique_leads_added").notNull().default(0),
    duplicatesMerged: integer("duplicates_merged").notNull().default(0),
    error: text("error"),
    startedAt: timestamp("started_at"),
    completedAt: timestamp("completed_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => ({
    campaignIdx: index("campaign_scraper_runs_campaign_idx").on(table.campaignId),
    campaignRunIdx: index("campaign_scraper_runs_campaign_run_idx").on(table.campaignRunId),
    statusIdx: index("campaign_scraper_runs_status_idx").on(table.status),
    runIdx: index("campaign_scraper_runs_run_idx").on(table.runId),
  })
);

export const emailEvents = pgTable(
  "email_events",
  {
    id: text("id").primaryKey().$defaultFn(() => createId()),
    leadId: text("lead_id")
      .notNull()
      .references(() => leads.id, { onDelete: "cascade" }),
    type: emailEventTypeEnum("type").notNull(),
    providerMessageId: text("provider_message_id"),
    payload: jsonb("payload"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => ({
    leadIdx: index("email_events_lead_idx").on(table.leadId),
    typeIdx: index("email_events_type_idx").on(table.type),
  })
);

export const leadEvents = pgTable(
  "lead_events",
  {
    id: text("id").primaryKey().$defaultFn(() => createId()),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaigns.id, { onDelete: "cascade" }),
    campaignRunId: text("campaign_run_id").references(() => campaignRuns.id, { onDelete: "cascade" }),
    leadId: text("lead_id").references(() => leads.id, { onDelete: "cascade" }),
    status: text("status").notNull(),
    message: text("message").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => ({
    campaignIdx: index("lead_events_campaign_idx").on(table.campaignId),
    campaignRunIdx: index("lead_events_campaign_run_idx").on(table.campaignRunId),
    leadIdx: index("lead_events_lead_idx").on(table.leadId),
    createdAtIdx: index("lead_events_created_at_idx").on(table.createdAt),
  })
);

/**
 * Runtime AI provider configuration. One row per provider; exactly one may be
 * active at a time, enforced by a partial unique index (see migration 0003).
 * `apiKeyEncrypted` is AES-256-GCM ciphertext — plaintext keys are never
 * stored, logged, or returned to the browser.
 */
export const aiProviderConfigs = pgTable(
  "ai_provider_configs",
  {
    id: text("id").primaryKey().$defaultFn(() => createId()),
    provider: aiProviderEnum("provider").notNull(),
    /** Null for local runtimes (Ollama) and keyless custom endpoints. */
    apiKeyEncrypted: text("api_key_encrypted"),
    apiKeyLast4: text("api_key_last4"),
    model: text("model").notNull(),
    /**
     * Settings for THIS provider only — never shared across providers.
     * ANTHROPIC: { workspaceId? }  OPENAI: { organizationId?, projectId? }
     * GOOGLE: {}. Never contains secrets.
     */
    extraConfig: jsonb("extra_config").$type<Record<string, unknown>>(),
    isActive: boolean("is_active").notNull().default(false),
    status: aiProviderStatusEnum("status").notNull().default("NOT_TESTED"),
    lastTestedAt: timestamp("last_tested_at"),
    lastError: text("last_error"),
    lastErrorCode: text("last_error_code"),
    /** Per-check outcome of the last test: auth / model / billing / config. */
    lastDiagnostics: jsonb("last_diagnostics").$type<Record<string, string>>(),
    /** Admin-chosen label, e.g. "My AI Server" for a custom endpoint. */
    displayName: text("display_name"),
    /** Overrides the catalog default; required for Ollama/custom endpoints. */
    baseUrl: text("base_url"),
    /** Disabled providers stay configured but are skipped by routing. */
    enabled: boolean("enabled").notNull().default(true),
    lastLatencyMs: integer("last_latency_ms"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => ({
    providerUnique: uniqueIndex("ai_provider_configs_provider_unique").on(table.provider),
  })
);

/** Non-sensitive audit trail: which provider/model served which feature. */
export const aiUsageEvents = pgTable(
  "ai_usage_events",
  {
    id: text("id").primaryKey().$defaultFn(() => createId()),
    provider: aiProviderEnum("provider").notNull(),
    model: text("model").notNull(),
    feature: aiFeatureEnum("feature").notNull(),
    success: boolean("success").notNull(),
    errorCode: text("error_code"),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    latencyMs: integer("latency_ms"),
    /** Which ai_models row served this call, when routing resolved one. */
    modelId: text("model_id"),
    /** True when the primary model failed and a fallback answered instead. */
    fallbackUsed: boolean("fallback_used").notNull().default(false),
    attempt: integer("attempt").notNull().default(1),
    /** Only set when the provider reports cost reliably. */
    costUsd: doublePrecision("cost_usd"),
    leadId: text("lead_id"),
    campaignId: text("campaign_id"),
    campaignRunId: text("campaign_run_id"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => ({
    createdAtIdx: index("ai_usage_events_created_at_idx").on(table.createdAt),
    featureIdx: index("ai_usage_events_feature_idx").on(table.feature),
    campaignRunIdx: index("ai_usage_events_campaign_run_idx").on(table.campaignRunId),
  })
);

/**
 * A model the admin has discovered and kept. Rows are created from live
 * provider discovery, so `contextWindow`/pricing are only ever populated with
 * what the provider actually reported — null means "unknown", never "free".
 */
export const aiModels = pgTable(
  "ai_models",
  {
    id: text("id").primaryKey().$defaultFn(() => createId()),
    providerConfigId: text("provider_config_id")
      .notNull()
      .references(() => aiProviderConfigs.id, { onDelete: "cascade" }),
    provider: aiProviderEnum("provider").notNull(),
    providerModelId: text("provider_model_id").notNull(),
    displayName: text("display_name").notNull(),
    enabled: boolean("enabled").notNull().default(false),
    contextWindow: integer("context_window"),
    maxOutputTokens: integer("max_output_tokens"),
    supportsTools: boolean("supports_tools"),
    supportsVision: boolean("supports_vision"),
    supportsJson: boolean("supports_json"),
    /** USD per 1M tokens, exactly as reported by the provider. */
    promptCostPerMTok: doublePrecision("prompt_cost_per_mtok"),
    completionCostPerMTok: doublePrecision("completion_cost_per_mtok"),
    availability: aiModelAvailabilityEnum("availability").notNull().default("NOT_TESTED"),
    lastTestedAt: timestamp("last_tested_at"),
    lastLatencyMs: integer("last_latency_ms"),
    lastError: text("last_error"),
    /** Raw provider metadata for display. Never contains secrets. */
    metadata: jsonb("metadata").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => ({
    modelUnique: uniqueIndex("ai_models_config_model_unique").on(
      table.providerConfigId,
      table.providerModelId
    ),
    enabledIdx: index("ai_models_enabled_idx").on(table.enabled),
  })
);

/** Which model serves which pipeline job, with an optional fallback chain. */
export const aiRoutingConfigs = pgTable(
  "ai_routing_configs",
  {
    id: text("id").primaryKey().$defaultFn(() => createId()),
    feature: aiFeatureKeyEnum("feature").notNull(),
    modelId: text("model_id").references(() => aiModels.id, { onDelete: "set null" }),
    /** Ordered ai_models ids tried when the primary cannot serve the request. */
    fallbackModelIds: jsonb("fallback_model_ids").$type<string[]>(),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => ({
    featureUnique: uniqueIndex("ai_routing_configs_feature_unique").on(table.feature),
  })
);

/**
 * An MCP tool server. This is NOT a model provider — MCP exposes tools and
 * resources that a tool-capable model may call.
 */
export const mcpServers = pgTable(
  "mcp_servers",
  {
    id: text("id").primaryKey().$defaultFn(() => createId()),
    name: text("name").notNull(),
    transport: mcpTransportEnum("transport").notNull(),
    /** HTTP/SSE transports. */
    url: text("url"),
    /** STDIO transport. */
    command: text("command"),
    args: jsonb("args").$type<string[]>(),
    /** Encrypted: may carry bearer tokens or secret headers. */
    authEncrypted: text("auth_encrypted"),
    /** Encrypted env vars for STDIO servers. */
    envEncrypted: text("env_encrypted"),
    enabled: boolean("enabled").notNull().default(true),
    status: text("status").notNull().default("NOT_TESTED"),
    lastConnectedAt: timestamp("last_connected_at"),
    lastError: text("last_error"),
    toolCount: integer("tool_count").notNull().default(0),
    resourceCount: integer("resource_count").notNull().default(0),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => ({
    nameUnique: uniqueIndex("mcp_servers_name_unique").on(table.name),
  })
);

/**
 * Per-tool permission. Nothing is callable until an admin enables it —
 * discovery alone never grants access.
 */
export const mcpTools = pgTable(
  "mcp_tools",
  {
    id: text("id").primaryKey().$defaultFn(() => createId()),
    serverId: text("server_id")
      .notNull()
      .references(() => mcpServers.id, { onDelete: "cascade" }),
    toolName: text("tool_name").notNull(),
    description: text("description"),
    inputSchema: jsonb("input_schema").$type<Record<string, unknown>>(),
    enabled: boolean("enabled").notNull().default(false),
    approvalMode: mcpApprovalModeEnum("approval_mode").notNull().default("REQUIRE_APPROVAL"),
    /** Features allowed to call this tool; empty means none. */
    allowedFeatures: jsonb("allowed_features").$type<string[]>(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => ({
    toolUnique: uniqueIndex("mcp_tools_server_tool_unique").on(table.serverId, table.toolName),
  })
);

export const campaignsRelations = relations(campaigns, ({ many }) => ({
  leads: many(leads),
  leadEvents: many(leadEvents),
  scraperRuns: many(campaignScraperRuns),
  runs: many(campaignRuns),
}));

export const leadsRelations = relations(leads, ({ one, many }) => ({
  campaign: one(campaigns, {
    fields: [leads.campaignId],
    references: [campaigns.id],
  }),
  campaignRun: one(campaignRuns, {
    fields: [leads.campaignRunId],
    references: [campaignRuns.id],
  }),
  events: many(emailEvents),
  leadEvents: many(leadEvents),
}));

export const leadEventsRelations = relations(leadEvents, ({ one }) => ({
  campaign: one(campaigns, {
    fields: [leadEvents.campaignId],
    references: [campaigns.id],
  }),
  lead: one(leads, {
    fields: [leadEvents.leadId],
    references: [leads.id],
  }),
  campaignRun: one(campaignRuns, {
    fields: [leadEvents.campaignRunId],
    references: [campaignRuns.id],
  }),
}));

export const campaignScraperRunsRelations = relations(campaignScraperRuns, ({ one }) => ({
  campaign: one(campaigns, {
    fields: [campaignScraperRuns.campaignId],
    references: [campaigns.id],
  }),
  campaignRun: one(campaignRuns, {
    fields: [campaignScraperRuns.campaignRunId],
    references: [campaignRuns.id],
  }),
}));

export const campaignRunsRelations = relations(campaignRuns, ({ one, many }) => ({
  campaign: one(campaigns, {
    fields: [campaignRuns.campaignId],
    references: [campaigns.id],
  }),
  leads: many(leads),
  leadEvents: many(leadEvents),
  scraperRuns: many(campaignScraperRuns),
}));

export const emailEventsRelations = relations(emailEvents, ({ one }) => ({
  lead: one(leads, {
    fields: [emailEvents.leadId],
    references: [leads.id],
  }),
}));

// ---------------------------------------------------------------------------
// Admin users registered from the dashboard. The env-configured admin
// (ADMIN_USERNAME / ADMIN_PASSWORD) remains the bootstrap account and is not
// stored here.
// ---------------------------------------------------------------------------

export const adminUsers = pgTable(
  "admin_users",
  {
    id: text("id").primaryKey().$defaultFn(() => createId()),
    username: text("username").notNull(),
    passwordHash: text("password_hash").notNull(),
    createdBy: text("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    usernameIdx: uniqueIndex("admin_users_username_idx").on(t.username),
  })
);

// ---------------------------------------------------------------------------
// Discovery engine: search captures, per-result source records, advertising
// evidence, website crawls and extracted contacts.
// ---------------------------------------------------------------------------

/** One Google results page captured by the Chrome extension. */
export const discoveryCaptures = pgTable(
  "discovery_captures",
  {
    id: text("id").primaryKey().$defaultFn(() => createId()),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaigns.id, { onDelete: "cascade" }),
    campaignRunId: text("campaign_run_id").references(() => campaignRuns.id, { onDelete: "set null" }),
    source: text("source").notNull().default("google_search_extension"),
    query: text("query"),
    pageUrl: text("page_url").notNull(),
    // Hash of the page HTML: re-sending the same capture is a no-op.
    contentHash: text("content_hash").notNull(),
    capturedAt: timestamp("captured_at", { withTimezone: true }).notNull(),
    organicCount: integer("organic_count").notNull().default(0),
    sponsoredCount: integer("sponsored_count").notNull().default(0),
    leadsCreated: integer("leads_created").notNull().default(0),
    leadsMerged: integer("leads_merged").notNull().default(0),
    skippedCount: integer("skipped_count").notNull().default(0),
    status: text("status").notNull().default("PROCESSED"),
    warning: text("warning"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    campaignIdx: index("discovery_captures_campaign_idx").on(t.campaignId),
    campaignHashUnique: uniqueIndex("discovery_captures_campaign_hash_unique").on(t.campaignId, t.contentHash),
  })
);

/**
 * Every individual result observed in a capture (organic or sponsored),
 * kept even when it was skipped or merged into an existing lead, so source
 * attribution is never lost.
 */
export const businessSources = pgTable(
  "business_sources",
  {
    id: text("id").primaryKey().$defaultFn(() => createId()),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaigns.id, { onDelete: "cascade" }),
    captureId: text("capture_id")
      .notNull()
      .references(() => discoveryCaptures.id, { onDelete: "cascade" }),
    leadId: text("lead_id").references(() => leads.id, { onDelete: "set null" }),
    // ORGANIC_SEARCH | GOOGLE_SEARCH_SPONSORED
    sourceType: text("source_type").notNull(),
    position: integer("position").notNull(),
    title: text("title"),
    snippet: text("snippet"),
    url: text("url"),
    domain: text("domain"),
    // CREATED | MERGED | SKIPPED
    outcome: text("outcome").notNull(),
    skipReason: text("skip_reason"),
    // Extra visible fields for local-pack results (phone, address, rating…).
    details: jsonb("details").$type<Record<string, unknown>>(),
    observedAt: timestamp("observed_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    captureResultUnique: uniqueIndex("business_sources_capture_result_unique").on(t.captureId, t.sourceType, t.position),
    leadIdx: index("business_sources_lead_idx").on(t.leadId),
    campaignIdx: index("business_sources_campaign_idx").on(t.campaignId),
  })
);

/**
 * Advertising evidence. VERIFIED rows come only from an ad block Google
 * itself labelled "Sponsored" on a captured results page. Observations are
 * point-in-time: a row says the ad was seen at observedAt, not that it is
 * running now.
 */
export const advertisingEvidence = pgTable(
  "advertising_evidence",
  {
    id: text("id").primaryKey().$defaultFn(() => createId()),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaigns.id, { onDelete: "cascade" }),
    leadId: text("lead_id").references(() => leads.id, { onDelete: "set null" }),
    captureId: text("capture_id").references(() => discoveryCaptures.id, { onDelete: "set null" }),
    // GOOGLE_SEARCH_SPONSORED (future: META_AD_LIBRARY, ...)
    category: text("category").notNull(),
    platform: text("platform").notNull(),
    // VERIFIED | UNVERIFIED | NOT_FOUND | INACCESSIBLE
    status: text("status").notNull(),
    advertiserName: text("advertiser_name"),
    adHeadline: text("ad_headline"),
    adDescription: text("ad_description"),
    displayUrl: text("display_url"),
    landingPageUrl: text("landing_page_url"),
    domain: text("domain"),
    sourceQuery: text("source_query"),
    sourceUrl: text("source_url"),
    verificationMethod: text("verification_method").notNull(),
    // Trimmed HTML of the ad block as captured — the evidence itself.
    evidenceHtml: text("evidence_html"),
    evidencePurgedAt: timestamp("evidence_purged_at", { withTimezone: true }),
    observedAt: timestamp("observed_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    leadIdx: index("advertising_evidence_lead_idx").on(t.leadId),
    campaignIdx: index("advertising_evidence_campaign_idx").on(t.campaignId),
    domainIdx: index("advertising_evidence_domain_idx").on(t.domain),
  })
);

/** One crawl of a lead's website by the custom crawler. */
export const websiteCrawls = pgTable(
  "website_crawls",
  {
    id: text("id").primaryKey().$defaultFn(() => createId()),
    // A crawl belongs to a campaign lead (leadId + campaignId) or to a Lead
    // Database record (businessLeadId + discoveryJobId).
    leadId: text("lead_id").references(() => leads.id, { onDelete: "cascade" }),
    campaignId: text("campaign_id").references(() => campaigns.id, { onDelete: "cascade" }),
    businessLeadId: text("business_lead_id").references(() => businessLeads.id, { onDelete: "cascade" }),
    discoveryJobId: text("discovery_job_id").references(() => discoveryJobs.id, { onDelete: "set null" }),
    domain: text("domain").notNull(),
    startUrl: text("start_url").notNull(),
    // RUNNING | COMPLETED | BLOCKED_BY_ROBOTS | FAILED
    status: text("status").notNull(),
    pagesCrawled: integer("pages_crawled").notNull().default(0),
    pagesPurgedAt: timestamp("pages_purged_at", { withTimezone: true }),
    pages: jsonb("pages").$type<{ url: string; status: number | null; kind: string; rendered: boolean; error?: string }[]>(),
    extracted: jsonb("extracted").$type<Record<string, unknown>>(),
    error: text("error"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => ({
    leadIdx: index("website_crawls_lead_idx").on(t.leadId),
    domainIdx: index("website_crawls_domain_idx").on(t.domain),
  })
);

/** Contact details extracted from a lead's website, with provenance. */
export const businessContacts = pgTable(
  "business_contacts",
  {
    id: text("id").primaryKey().$defaultFn(() => createId()),
    // Either a campaign lead (leadId) or a Lead Database record (businessLeadId).
    leadId: text("lead_id").references(() => leads.id, { onDelete: "cascade" }),
    businessLeadId: text("business_lead_id").references(() => businessLeads.id, { onDelete: "cascade" }),
    crawlId: text("crawl_id").references(() => websiteCrawls.id, { onDelete: "set null" }),
    // Emails: GENERAL | INFO | CONTACT | SALES | SUPPORT | MARKETING | PERSONAL | OTHER
    contactType: text("contact_type"),
    // Email validation checks (syntax, domain, mx, disposable, role) — never SMTP.
    validation: jsonb("validation").$type<Record<string, unknown>>(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
    // EMAIL | PHONE | SOCIAL
    type: text("type").notNull(),
    value: text("value").notNull(),
    normalized: text("normalized").notNull(),
    sourcePage: text("source_page"),
    // mailto | text | cfemail | deobfuscated | tel | jsonld | link
    extractionMethod: text("extraction_method").notNull(),
    // Extracted ≠ deliverable: emails stay UNVERIFIED until checked.
    verificationStatus: text("verification_status").notNull().default("UNVERIFIED"),
    discoveredAt: timestamp("discovered_at", { withTimezone: true }).notNull().defaultNow(),
    /** Emails: GENERAL | SALES | SUPPORT | DEPARTMENT | PERSONAL | FREEMAIL | EXTERNAL (relation to the business). */
    emailCategory: text("email_category"),
    /** Why the contact belongs to the business: page title, addresses on that page, domain relation. */
    evidence: jsonb("evidence").$type<Record<string, unknown>>(),
  },
  (t) => ({
    leadTypeValueUnique: uniqueIndex("business_contacts_lead_type_value_unique").on(t.leadId, t.type, t.normalized),
    businessLeadTypeValueUnique: uniqueIndex("business_contacts_blead_type_value_unique").on(t.businessLeadId, t.type, t.normalized),
  })
);

/** Scoped, hashed tokens for the Chrome extension. The raw token is shown once. */
export const extensionTokens = pgTable(
  "extension_tokens",
  {
    id: text("id").primaryKey().$defaultFn(() => createId()),
    name: text("name").notNull(),
    tokenHash: text("token_hash").notNull(),
    tokenPrefix: text("token_prefix").notNull(),
    scopes: jsonb("scopes").$type<string[]>().notNull().default([]),
    createdBy: text("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    replacedById: text("replaced_by_id"),
  },
  (t) => ({
    hashUnique: uniqueIndex("extension_tokens_hash_unique").on(t.tokenHash),
  })
);

/** Possible same-business pairs found by entity resolution (merged or flagged). */
export const leadIdentityMatches = pgTable(
  "lead_identity_matches",
  {
    id: text("id").primaryKey().$defaultFn(() => createId()),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaigns.id, { onDelete: "cascade" }),
    leadId: text("lead_id")
      .notNull()
      .references(() => leads.id, { onDelete: "cascade" }),
    matchedLeadId: text("matched_lead_id")
      .notNull()
      .references(() => leads.id, { onDelete: "cascade" }),
    score: integer("score").notNull(),
    signals: jsonb("signals").$type<{ signal: string; value: string; weight: number }[]>().notNull().default([]),
    // MERGED | FLAGGED
    decision: text("decision").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    pairUnique: uniqueIndex("lead_identity_matches_pair_unique").on(t.leadId, t.matchedLeadId),
    campaignIdx: index("lead_identity_matches_campaign_idx").on(t.campaignId),
  })
);

/** One row per retention cleanup execution (dry run or real). */
export const retentionRuns = pgTable("retention_runs", {
  id: text("id").primaryKey().$defaultFn(() => createId()),
  dryRun: boolean("dry_run").notNull(),
  trigger: text("trigger").notNull(),
  settings: jsonb("settings").$type<Record<string, unknown>>().notNull(),
  summary: jsonb("summary").$type<Record<string, unknown>>(),
  error: text("error"),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
});

// ---------------------------------------------------------------------------
// Lead Database (campaign-independent) and multi-source discovery jobs.
// A campaign lead (`leads` row with business_lead_id) is the campaign↔lead link.
// ---------------------------------------------------------------------------

/** Registry row per discovery source adapter: enable flag, non-secret config, stats. */
export const discoverySources = pgTable("discovery_sources", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  // search | map | directory | social | seed
  kind: text("kind").notNull(),
  enabled: boolean("enabled").notNull().default(true),
  config: jsonb("config").$type<Record<string, unknown>>().notNull().default({}),
  lastSuccessAt: timestamp("last_success_at", { withTimezone: true }),
  lastErrorAt: timestamp("last_error_at", { withTimezone: true }),
  lastError: text("last_error"),
  totalRecords: integer("total_records").notNull().default(0),
  errorCount: integer("error_count").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export interface DiscoveryJobOptions {
  extractEmails?: boolean;
  extractPhones?: boolean;
  extractBusinessInfo?: boolean;
  extractSocial?: boolean;
  discoverContactPages?: boolean;
  aiClassification?: boolean;
  /** Set by the Custom Crawler page. */
  customCrawler?: boolean;
  /** Lead qualification: wanted business types and thresholds (defaults in classification/qualification.ts). */
  qualification?: {
    businessTypes?: ("CONTRACTOR" | "SUPPLIER" | "MANUFACTURER" | "RELATED")[];
    minIndustryRelevance?: number;
    minBusinessTypeConfidence?: number;
    countryRequirement?: "CONFIRMED" | "LIKELY";
  };
}

export interface DiscoveryLocation {
  country?: string;
  countryCode?: string;
  state?: string;
  city?: string;
}

export const discoveryJobs = pgTable(
  "discovery_jobs",
  {
    id: text("id").primaryKey().$defaultFn(() => createId()),
    name: text("name").notNull(),
    // PENDING | QUEUED | RUNNING | PAUSED | COMPLETED | COMPLETED_WITH_WARNINGS | FAILED | CANCELLED
    status: text("status").notNull().default("PENDING"),
    industry: text("industry"),
    category: text("category"),
    keywords: jsonb("keywords").$type<string[]>().notNull().default([]),
    locations: jsonb("locations").$type<DiscoveryLocation[]>().notNull().default([]),
    sources: jsonb("sources").$type<string[]>().notNull().default([]),
    seedUrls: jsonb("seed_urls").$type<string[]>().notNull().default([]),
    requireWebsite: boolean("require_website").notNull().default(true),
    targetLeadCount: integer("target_lead_count").notNull(),
    minLeadScore: integer("min_lead_score").notNull().default(0),
    /** Results whose relevance (0-100) is below this are kept but excluded from the job's leads. */
    minRelevance: integer("min_relevance").notNull().default(0),
    /** Follow links from relevant business sites to related businesses (one hop). */
    expandLinks: boolean("expand_links").notNull().default(false),
    /** Custom Crawler options: what to extract, AI classification. */
    options: jsonb("options").$type<DiscoveryJobOptions>().notNull().default({}),
    maxDepth: integer("max_depth").notNull(),
    maxPagesPerDomain: integer("max_pages_per_domain").notNull(),
    stats: jsonb("stats").$type<Record<string, number>>().notNull().default({}),
    warnings: jsonb("warnings").$type<string[]>().notNull().default([]),
    error: text("error"),
    createdBy: text("created_by"),
    /** Set when a Lead Database campaign started this job: its qualified leads are added to that campaign run. */
    campaignId: text("campaign_id").references(() => campaigns.id, { onDelete: "set null" }),
    campaignRunId: text("campaign_run_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({ statusIdx: index("discovery_jobs_status_idx").on(t.status), campaignIdx: index("discovery_jobs_campaign_idx").on(t.campaignId) })
);

export const discoveryJobSources = pgTable(
  "discovery_job_sources",
  {
    id: text("id").primaryKey().$defaultFn(() => createId()),
    jobId: text("job_id")
      .notNull()
      .references(() => discoveryJobs.id, { onDelete: "cascade" }),
    sourceId: text("source_id").notNull(),
    // PENDING | RUNNING | COMPLETED | FAILED | SKIPPED
    status: text("status").notNull().default("PENDING"),
    cursor: jsonb("cursor").$type<unknown>(),
    recordsFound: integer("records_found").notNull().default(0),
    error: text("error"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => ({ jobSourceUnique: uniqueIndex("discovery_job_sources_job_source_unique").on(t.jobId, t.sourceId) })
);

/** The Lead Database: one row per real-world business, across all jobs and campaigns. */
export const businessLeads = pgTable(
  "business_leads",
  {
    id: text("id").primaryKey().$defaultFn(() => createId()),
    // domain when known, otherwise name|city|phone-or-address — unique, so
    // concurrent discoveries of the same business converge on one row.
    identityKey: text("identity_key").notNull(),
    companyName: text("company_name").notNull(),
    normalizedName: text("normalized_name").notNull(),
    domain: text("domain"),
    website: text("website"),
    email: text("email"),
    emailType: text("email_type"),
    // UNKNOWN | SYNTAX_VALID | DOMAIN_VALID | MX_VALID | SMTP_UNCONFIRMED | INVALID | DISPOSABLE | ROLE_BASED
    emailStatus: text("email_status").notNull().default("UNKNOWN"),
    emailRoleBased: boolean("email_role_based").notNull().default(false),
    phone: text("phone"),
    phoneRaw: text("phone_raw"),
    phoneCountry: text("phone_country"),
    address: text("address"),
    city: text("city"),
    state: text("state"),
    country: text("country"),
    countryCode: text("country_code"),
    postalCode: text("postal_code"),
    industry: text("industry"),
    category: text("category"),
    description: text("description"),
    /** Visible text sampled by the last crawl (capped); feeds the local full-text search index. */
    /** WhatsApp number published by the business itself (wa.me / api.whatsapp.com link), E.164. */
    whatsapp: text("whatsapp"),
    /** Page the WhatsApp link was found on. */
    whatsappSource: text("whatsapp_source"),
    /** Optional AI classification of the business from its own site text. */
    aiClassification: jsonb("ai_classification").$type<Record<string, unknown>>(),
    /** Rule-based industry/business-type classification from the last qualification (see classification/). */
    classification: jsonb("classification").$type<Record<string, unknown>>(),
    siteText: text("site_text"),
    contactPageUrl: text("contact_page_url"),
    aboutPageUrl: text("about_page_url"),
    social: jsonb("social").$type<Record<string, string>>().notNull().default({}),
    leadScore: integer("lead_score"),
    scoreBreakdown: jsonb("score_breakdown").$type<Record<string, number>>(),
    // EXCELLENT | GOOD | AVERAGE | LOW
    quality: text("quality"),
    confidence: integer("confidence"),
    // NEW | REVIEWED | REJECTED | DO_NOT_CONTACT
    status: text("status").notNull().default("NEW"),
    // PENDING | CRAWLED | FAILED | SKIPPED
    crawlStatus: text("crawl_status").notNull().default("PENDING"),
    crawlError: text("crawl_error"),
    duplicateOfId: text("duplicate_of_id"),
    firstDiscoveredAt: timestamp("first_discovered_at", { withTimezone: true }).notNull().defaultNow(),
    lastVerifiedAt: timestamp("last_verified_at", { withTimezone: true }),
    lastCrawledAt: timestamp("last_crawled_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    identityUnique: uniqueIndex("business_leads_identity_unique").on(t.identityKey),
    domainIdx: index("business_leads_domain_idx").on(t.domain),
    countryCityIdx: index("business_leads_country_city_idx").on(t.countryCode, t.city),
    scoreIdx: index("business_leads_score_idx").on(t.leadScore),
    emailStatusIdx: index("business_leads_email_status_idx").on(t.emailStatus),
    createdIdx: index("business_leads_created_idx").on(t.createdAt),
    emailIdx: index("business_leads_email_idx").on(t.email),
    phoneIdx: index("business_leads_phone_idx").on(t.phone),
  })
);

/** Every record a source returned for a job — the source history of each lead. */
export const discoveryResults = pgTable(
  "discovery_results",
  {
    id: text("id").primaryKey().$defaultFn(() => createId()),
    jobId: text("job_id")
      .notNull()
      .references(() => discoveryJobs.id, { onDelete: "cascade" }),
    sourceId: text("source_id").notNull(),
    businessLeadId: text("business_lead_id").references(() => businessLeads.id, { onDelete: "set null" }),
    externalId: text("external_id").notNull(),
    sourceUrl: text("source_url"),
    record: jsonb("record").$type<Record<string, unknown>>().notNull(),
    // CREATED | MERGED | FLAGGED | SKIPPED
    outcome: text("outcome").notNull(),
    skipReason: text("skip_reason"),
    matchScore: integer("match_score"),
    /** Relevance to this job's keywords/country/business type, 0-100 (null = not scored yet). */
    relevance: integer("relevance"),
    relevanceReasons: jsonb("relevance_reasons").$type<string[]>(),
    /** QUALIFIED | REJECTED | NEEDS_REVIEW | PARTIALLY_ENRICHED | CONTACT_MISSING | CRAWL_FAILED (null = not decided yet). */
    leadStatus: text("lead_status"),
    /** CONTRACTOR | SUPPLIER | MANUFACTURER | RELATED | UNRELATED. */
    businessCategory: text("business_category"),
    /** "Roofing Supplier", "Government website". */
    businessLabel: text("business_label"),
    industry: text("industry"),
    businessTypeConfidence: integer("business_type_confidence"),
    /** CONFIRMED | LIKELY | UNKNOWN | MISMATCH. */
    countryStatus: text("country_status"),
    countryConfidence: integer("country_confidence"),
    contactQuality: integer("contact_quality"),
    sourceReliability: integer("source_reliability"),
    /** Full decision: scores, evidence, reasons. */
    qualification: jsonb("qualification").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    jobStatusIdx: index("discovery_results_job_status_idx").on(t.jobId, t.leadStatus),
    jobSourceExtUnique: uniqueIndex("discovery_results_job_source_ext_unique").on(t.jobId, t.sourceId, t.externalId),
    leadIdx: index("discovery_results_lead_idx").on(t.businessLeadId),
    jobIdx: index("discovery_results_job_idx").on(t.jobId),
  })
);

/** Medium-confidence duplicate candidates in the Lead Database, for manual review. */
export const businessLeadMatches = pgTable(
  "business_lead_matches",
  {
    id: text("id").primaryKey().$defaultFn(() => createId()),
    businessLeadId: text("business_lead_id")
      .notNull()
      .references(() => businessLeads.id, { onDelete: "cascade" }),
    matchedBusinessLeadId: text("matched_business_lead_id")
      .notNull()
      .references(() => businessLeads.id, { onDelete: "cascade" }),
    score: integer("score").notNull(),
    signals: jsonb("signals").$type<{ signal: string; value: string; weight: number }[]>().notNull().default([]),
    // FLAGGED | MERGED
    decision: text("decision").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({ pairUnique: uniqueIndex("business_lead_matches_pair_unique").on(t.businessLeadId, t.matchedBusinessLeadId) })
);

/** Runtime settings changed from the dashboard; a missing key falls back to env. */
export const appSettings = pgTable("app_settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").$type<Record<string, unknown>>().notNull(),
  updatedBy: text("updated_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Live log of a discovery job, shown on the job page. */
export const discoveryJobEvents = pgTable(
  "discovery_job_events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    jobId: text("job_id")
      .notNull()
      .references(() => discoveryJobs.id, { onDelete: "cascade" }),
    // info | success | warning | error
    level: text("level").notNull().default("info"),
    // job | source | search | lead | crawl | retry
    type: text("type").notNull(),
    message: text("message").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({ jobIdIdx: index("discovery_job_events_job_id_idx").on(t.jobId, t.id) })
);

/** A WhatsApp sending account: Baileys (linked device, unofficial) or WhatsApp Business Cloud API (official). */
export const whatsappAccounts = pgTable("whatsapp_accounts", {
  id: text("id").primaryKey().$defaultFn(() => createId()),
  label: text("label").notNull(),
  provider: text("provider").notNull(), // BAILEYS | CLOUD_API
  phoneNumber: text("phone_number"),
  // DISCONNECTED | CONNECTING | QR_READY | CONNECTED | RECONNECTING | LOGGED_OUT | ERROR
  status: text("status").notNull().default("DISCONNECTED"),
  /** What the user asked for (CONNECTED / DISCONNECTED); the worker reconciles towards it. */
  desiredState: text("desired_state").notNull().default("DISCONNECTED"),
  /** Cloud API: encrypted JSON { phoneNumberId, accessToken, appSecret, verifyToken }. */
  cloudConfigEnc: text("cloud_config_enc"),
  lastConnectedAt: timestamp("last_connected_at", { withTimezone: true }),
  lastDisconnectedAt: timestamp("last_disconnected_at", { withTimezone: true }),
  lastError: text("last_error"),
  /** Set by the sending guardrails (circuit breaker); nothing is sent until an admin resumes. */
  sendingPausedAt: timestamp("sending_paused_at", { withTimezone: true }),
  sendingPausedReason: text("sending_paused_reason"),
  createdBy: text("created_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Baileys auth state (creds + Signal keys), AES-256-GCM encrypted, one row per key. */
export const whatsappAuthState = pgTable(
  "whatsapp_auth_state",
  {
    accountId: text("account_id").notNull().references(() => whatsappAccounts.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    keyId: text("key_id").notNull(),
    valueEnc: text("value_enc").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({ pk: primaryKey({ columns: [t.accountId, t.type, t.keyId] }) })
);

/** One generated outreach message per lead and channel, with its review and delivery state. */
export const outreachMessages = pgTable(
  "outreach_messages",
  {
    id: text("id").primaryKey().$defaultFn(() => createId()),
    campaignId: text("campaign_id").notNull().references(() => campaigns.id, { onDelete: "cascade" }),
    leadId: text("lead_id").notNull().references(() => leads.id, { onDelete: "cascade" }),
    channel: text("channel").notNull(), // WHATSAPP (email keeps using the leads columns)
    recipient: text("recipient"),
    subject: text("subject"),
    body: text("body").notNull(),
    // GENERATED | APPROVED | REJECTED | QUEUED | SENDING | SENT | DELIVERED | READ | FAILED | OPTED_OUT | TEST_SENT
    status: text("status").notNull().default("GENERATED"),
    whatsappAccountId: text("whatsapp_account_id").references(() => whatsappAccounts.id, { onDelete: "set null" }),
    providerMessageId: text("provider_message_id"),
    testSend: boolean("test_send").notNull().default(false),
    generatedBy: text("generated_by"),
    edited: boolean("edited").notNull().default(false),
    reviewedBy: text("reviewed_by"),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    rejectReason: text("reject_reason"),
    queuedAt: timestamp("queued_at", { withTimezone: true }),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    readAt: timestamp("read_at", { withTimezone: true }),
    failedAt: timestamp("failed_at", { withTimezone: true }),
    error: text("error"),
    attempts: integer("attempts").notNull().default(0),
    metadata: jsonb("metadata").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    campaignLeadChannel: uniqueIndex("outreach_messages_campaign_lead_channel_unique").on(t.campaignId, t.leadId, t.channel),
    statusIdx: index("outreach_messages_status_idx").on(t.campaignId, t.channel, t.status),
    providerIdx: index("outreach_messages_provider_id_idx").on(t.providerMessageId),
  })
);

export const messageDeliveryEvents = pgTable(
  "message_delivery_events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    messageId: text("message_id").notNull().references(() => outreachMessages.id, { onDelete: "cascade" }),
    status: text("status").notNull(),
    detail: jsonb("detail").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({ messageIdx: index("message_delivery_events_message_idx").on(t.messageId, t.id) })
);

/** Consent / opt-out history per contact address; the latest record wins. */
export const contactConsentRecords = pgTable(
  "contact_consent_records",
  {
    id: text("id").primaryKey().$defaultFn(() => createId()),
    channel: text("channel").notNull(), // WHATSAPP | EMAIL
    address: text("address").notNull(), // E.164 phone or lower-case email
    status: text("status").notNull(), // OPTED_IN | OPTED_OUT
    source: text("source").notNull(), // e.g. "inbound message", "web form", "manual", "STOP reply"
    evidence: text("evidence"),
    recordedBy: text("recorded_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({ lookupIdx: index("contact_consent_lookup_idx").on(t.channel, t.address, t.createdAt) })
);
