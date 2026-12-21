export interface Campaign {
  id: string;
  name: string;
  description: string | null;
  industry: string;
  location: string;
  searchKeywords: string[] | null;
  emailSubjectTemplate: string | null;
  emailBodyTemplate: string | null;
  senderName: string | null;
  outreachStrategy: OutreachStrategy;
  customPitch: string | null;
  emailDetailLevel: EmailDetailLevel;
  emailTone: EmailTone;
  customTone: string | null;
  targetLeadCount: number;
  scrapedCount: number;
  scrapeTopUpAttempts: number;
  lastScrapeUniqueCount: number;
  qualifiedCount: number;
  emailReadyCount: number;
  emailsSent: number;
  emailsFailed: number;
  replies: number;
  unsubscribed: number;
  status: string;
  scraperConfigId: string | null;
  scraperConfigIds: string[] | null;
  leadLimitMode: "total_campaign" | "limit_per_scraper";
  discoveryMode: "apify" | "search_capture" | "lead_database";
  requireWebsite: boolean;
  testMode: boolean;
  /** Outreach channel(s); adding leads never sends. */
  channel: CampaignChannel;
  requireApproval: boolean;
  whatsappAccountId: string | null;
  outreachProfileId: string | null;
  liveEnabledAt: string | null;
  liveEnabledBy: string | null;
  sourceProvider: string | null;
  sourceScraper: string | null;
  sourceActorId: string | null;
  currentCampaignRunId: string | null;
  scraperRuns?: CampaignScraperRun[];
  runs?: CampaignRun[];
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  /**
   * Counts derived live from `leads` (GET /api/campaigns only). Preferred over
   * the counter columns above, which are only written at stage transitions.
   */
  liveStats?: CampaignLiveStats | null;
}

export interface CampaignRunStats {
  leadsFound: number;
  validEmails: number;
  emailsSent: number;
  emailsFailed: number;
  emailsBounced: number;
  replies: number;
  successRate: number;
}

export type OutreachStrategy =
  | "auto"
  | "website_redesign"
  | "conversion_optimization"
  | "website_modernization"
  | "mobile_ux"
  | "performance"
  | "technical_issues"
  | "custom";

export type EmailDetailLevel = "concise" | "standard" | "detailed";
export type EmailTone = "professional" | "consultative" | "friendly_professional" | "direct" | "custom";

export interface OutreachProfile {
  id: string;
  fullName: string;
  jobTitle: string | null;
  companyName: string | null;
  senderEmail: string | null;
  replyToEmail: string | null;
  phone: string | null;
  portfolioUrl: string | null;
  companyWebsiteUrl: string | null;
  githubUrl: string | null;
  linkedinUrl: string | null;
  behanceUrl: string | null;
  dribbbleUrl: string | null;
  bookingUrl: string | null;
  location: string | null;
  bio: string | null;
  defaultCta: string | null;
  signature: string | null;
  physicalAddress: string | null;
  label?: string | null;
  whatWeDo?: string | null;
  servicesOffered?: string | null;
  idealCustomer?: string | null;
  targetIndustries?: string[];
  valueProposition?: string | null;
  preferredTone?: "professional" | "friendly" | "consultative" | "direct";
  messageLength?: "short" | "medium" | "long";
  whatsappIntro?: string | null;
  isDefault?: boolean;
  /** Fields the AI pitch still needs (from /api/outreach-profile/profiles). */
  missingForPitch?: string[];
  createdAt: string;
  updatedAt: string;
}

export interface WebsiteAnalysis {
  reachable: boolean | null;
  https: boolean | null;
  mobileFriendly: boolean | null;
  title: string | null;
  description: string | null;
  detectedIssues: string[];
  detectedStrengths: string[];
  services: string[];
  trustSignals: string[];
  ctas: string[];
  contactMethods: string[];
  socialLinks: string[];
  notes: string[];
}

export interface CampaignRun {
  id: string;
  campaignId: string;
  runNumber: number;
  runUid: string;
  status: string;
  configSnapshot: Record<string, unknown>;
  leadsRequested: number;
  leadsFound: number;
  validEmails: number;
  emailsSent: number;
  emailsFailed: number;
  emailsBounced: number;
  replies: number;
  startedAt: string | null;
  completedAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  durationMs: number | null;
  successRate: number;
  stats?: CampaignRunStats;
}

export interface CampaignAnalyticsPoint {
  date: string;
  campaignRuns: number;
  emailsSent: number;
}

export interface CampaignPerformanceRow {
  campaignId: string;
  campaignName: string;
  runs: number;
  leadsFound: number;
  emailsSent: number;
  failed: number;
  replies: number;
  successRate: number;
}

export interface CampaignAnalytics {
  kpis: {
    totalCampaigns: number;
    totalCampaignRuns: number;
    activeCampaigns: number;
    completedCampaigns: number;
    totalLeadsFound: number;
    totalEmailsSent: number;
    failedEmails: number;
    replies: number;
    successRate: number;
  };
  timeline: CampaignAnalyticsPoint[];
  performance: CampaignPerformanceRow[];
}

export interface CampaignLiveStats {
  scraped: number;
  qualified: number;
  emailsFound: number;
  emailReady: number;
  sent: number;
  failed: number;
  replies: number;
  unsubscribed: number;
}

export interface Lead {
  id: string;
  campaignId: string;
  campaignRunId: string | null;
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
  source: string;
  sourceProvider: string | null;
  sourceScraper: string | null;
  sourceActorId: string | null;
  sourceRunId: string | null;
  leadSources:
    | {
        scraperConfigId: string | null;
        scraperName: string;
        provider: string;
        actorId: string;
        runId: string | null;
        discoveredAt: string;
      }[]
    | null;
  scrapeStatus: string;
  qualificationStatus: string;
  emailDiscoveryStatus: "PENDING" | "IN_PROGRESS" | "COMPLETED" | "FAILED";
  emailDiscoveryCompletedAt: string | null;
  emailDiscoveryError: string | null;
  emailGenerationStatus: "PENDING" | "IN_PROGRESS" | "COMPLETED" | "FAILED";
  emailGenerationError: string | null;
  pipelineCurrentStage:
    | "SCRAPING"
    | "QUALIFICATION"
    | "EMAIL_DISCOVERY"
    | "EMAIL_GENERATION"
    | "EMAIL_DELIVERY"
    | null;
  websiteOpportunityScore: number | null;
  websiteIssues: string[] | null;
  websiteAnalysis: WebsiteAnalysis | null;
  emailStatus: string;
  emailSubject: string | null;
  emailBody: string | null;
  emailPlainTextBody: string | null;
  emailHtmlBody: string | null;
  pitchType: string | null;
  primaryOpportunity: string | null;
  secondaryOpportunity: string | null;
  emailVariant: string | null;
  aiModel: string | null;
  emailGeneratedAt: string | null;
  generationMetadata: Record<string, unknown> | null;
  emailSentAt: string | null;
  emailError: string | null;
  emailErrorCode: string | null;
  smtpResponse: string | null;
  emailFailedAt: string | null;
  isTestSend: boolean;
  unsubscribeStatus: boolean;
  blocked: boolean;
  retryCount: number;
  lastError: string | null;
  /** Which pipeline stage failed — distinguishes AI failures from SMTP ones. */
  failureStage:
    | "SCRAPING_FAILED"
    | "EMAIL_DISCOVERY_FAILED"
    | "AI_ANALYSIS_FAILED"
    | "AI_EMAIL_GENERATION_FAILED"
    | "EMAIL_VALIDATION_FAILED"
    | "SMTP_SEND_FAILED"
    | null;
  createdAt: string;
  /** Only present on the cross-campaign GET /api/leads response. */
  campaignName?: string | null;
}

/** Cross-campaign or per-campaign lead totals from GET /api/stats/overview. */
export interface LeadStats {
  totalLeads: number;
  qualifiedLeads: number;
  emailsFound: number;
  emailReady: number;
  emailsSent: number;
  replies: number;
  failed: number;
  unsubscribed: number;
}

export interface SessionUser {
  user: string;
  displayName: string;
  role: string;
}

export interface AdminUser {
  id: string;
  username: string;
  createdBy: string | null;
  createdAt: string;
}

export interface AdminUsersResponse {
  envAdmin: string;
  currentUser: string | null;
  users: AdminUser[];
}

export interface SmtpStatus {
  configured: boolean;
  ok: boolean;
  provider: "smtp";
  hostConfigured: boolean;
  port: number;
  secure: boolean;
  authConfigured: boolean;
  fromConfigured: boolean;
  replyToConfigured: boolean;
  lastError?: string;
}

export interface ScraperConfig {
  id: string;
  name: string;
  provider: "apify";
  actorId: string;
  actorType: string;
  description: string | null;
  isActive: boolean;
  status: string;
  capabilities: string[];
  inputSchemaJson: Record<string, unknown>;
  outputMappingJson: Record<string, string>;
  lastTestedAt: string | null;
  lastError: string | null;
  tokenMasked: string;
  createdAt: string;
  updatedAt: string;
}

export type ScraperDisplay = Omit<ScraperConfig, "id" | "createdAt" | "updatedAt"> & {
  id: string | null;
  createdAt?: string;
  updatedAt?: string;
  isFallback?: boolean;
};

export interface ScrapersResponse {
  scrapers: ScraperConfig[];
  enabledScrapers: ScraperConfig[];
  activeScraper: ScraperDisplay;
  fallbackScraper: ScraperDisplay;
  presets: Record<string, unknown>;
}

export interface CampaignScraperRun {
  id: string;
  campaignId: string;
  campaignRunId: string | null;
  scraperConfigId: string | null;
  scraperName: string;
  provider: string;
  actorId: string;
  status: "PENDING" | "RUNNING" | "COMPLETED" | "FAILED" | "PARTIAL" | string;
  runId: string | null;
  datasetId: string | null;
  apifyStatus: string | null;
  ingestCursor: number;
  ingestCompleted: boolean;
  leadsReturned: number;
  uniqueLeadsAdded: number;
  duplicatesMerged: number;
  error: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type AIProviderName =
  | "OPENAI" | "ANTHROPIC" | "GOOGLE" | "DEEPSEEK" | "GROQ"
  | "OPENROUTER" | "TOGETHER" | "MISTRAL" | "XAI" | "OLLAMA" | "OPENAI_COMPATIBLE";

export type AIFeatureKey =
  | "LEAD_ANALYSIS" | "LEAD_QUALIFICATION" | "EMAIL_GENERATION" | "LEAD_SCORING" | "GENERAL_AI";

export type PricingTier = "FREE" | "LOW_COST" | "PAID" | "LOCAL" | "UNKNOWN";

export type AIModelAvailability =
  | "AVAILABLE" | "NOT_TESTED" | "INVALID_KEY" | "MODEL_UNAVAILABLE"
  | "BILLING_REQUIRED" | "RATE_LIMITED" | "OFFLINE" | "ERROR";

/** Static facts about a connectable provider, from GET /api/ai/catalog. */
export interface ProviderDefinition {
  id: AIProviderName;
  label: string;
  kind: "openai" | "openai-compatible" | "anthropic" | "google" | "ollama";
  defaultBaseUrl: string | null;
  requiresApiKey: boolean;
  requiresBaseUrl: boolean;
  supportsModelDiscovery: boolean;
  apiKeyUrl: string | null;
  description: string;
}

/** A model discovered from a provider. Null fields mean "provider did not say". */
export interface AIModel {
  id: string;
  providerConfigId: string;
  provider: AIProviderName;
  providerLabel: string;
  providerModelId: string;
  displayName: string;
  enabled: boolean;
  contextWindow: number | null;
  maxOutputTokens: number | null;
  supportsTools: boolean | null;
  supportsVision: boolean | null;
  supportsJson: boolean | null;
  promptCostPerMTok: number | null;
  completionCostPerMTok: number | null;
  pricingTier: PricingTier;
  availability: AIModelAvailability;
  lastTestedAt: string | null;
  lastLatencyMs: number | null;
  lastError: string | null;
}

export interface AIRoute {
  feature: AIFeatureKey;
  label: string;
  modelId: string | null;
  fallbackModelIds: string[];
  enabled: boolean;
  /** What this feature would actually use right now. */
  resolvedModel: string | null;
}

export interface ModelTestResult {
  modelId: string;
  displayName: string;
  provider: AIProviderName;
  ok: boolean;
  availability: AIModelAvailability;
  latencyMs?: number;
  code?: string | null;
  message?: string | null;
  diagnostics?: AIDiagnostics;
}

export type McpTransport = "HTTP" | "STREAMABLE_HTTP" | "SSE" | "STDIO";
export type McpApprovalMode = "AUTO" | "REQUIRE_APPROVAL" | "DISABLED";

export interface McpServer {
  id: string;
  name: string;
  transport: McpTransport;
  url: string | null;
  command: string | null;
  args: string[];
  /** Whether credentials are stored — never the credentials themselves. */
  authConfigured: boolean;
  envConfigured: boolean;
  enabled: boolean;
  status: string;
  lastConnectedAt: string | null;
  lastError: string | null;
  toolCount: number;
  resourceCount: number;
}

export interface McpTool {
  id: string;
  serverId: string;
  toolName: string;
  description: string | null;
  inputSchema: Record<string, unknown> | null;
  enabled: boolean;
  approvalMode: McpApprovalMode;
  allowedFeatures: string[];
  /** Name suggests it changes state or sends something. */
  sensitive: boolean;
}

export type AIProviderStatus =
  | "NOT_TESTED"
  | "CONNECTED"
  | "AUTH_ERROR"
  | "INSUFFICIENT_CREDITS"
  | "MODEL_NOT_FOUND"
  | "RATE_LIMIT"
  | "WORKSPACE_ERROR"
  | "CONFIG_REQUIRED"
  | "PERMISSION_ERROR"
  | "ERROR";

export type DiagnosticState = "pass" | "fail" | "unknown";

/** Per-check outcome of a connection test. */
export interface AIDiagnostics {
  authentication: DiagnosticState;
  modelAccess: DiagnosticState;
  billing: DiagnosticState;
  configuration: DiagnosticState;
}

export interface AIProviderConfig {
  id: string;
  kind: string;
  apiKeyConfigured: boolean;
  requiresApiKey: boolean;
  baseUrl: string | null;
  enabled: boolean;
  lastLatencyMs: number | null;
  modelCount: number;
  provider: AIProviderName;
  label: string;
  /** Masked — the real key never reaches the browser. */
  apiKeyMasked: string | null;
  model: string;
  workspaceId: string | null;
  isActive: boolean;
  status: AIProviderStatus;
  lastTestedAt: string | null;
  /** Plain-language explanation — never raw provider JSON. */
  lastError: string | null;
  lastErrorCode: string | null;
  diagnostics: AIDiagnostics | null;
  /** False when the provider is in a state that cannot serve requests. */
  canActivate: boolean;
  configured: boolean;
}

export interface AIProvidersResponse {
  providers: AIProviderConfig[];
  encryptionConfigured: boolean;
}

export interface AICatalogResponse {
  providers: ProviderDefinition[];
  features: { key: AIFeatureKey; label: string }[];
}

export interface AITestResponse {
  ok: boolean;
  provider: AIProviderName;
  label: string;
  model: string;
  responseTime: number;
  latencyMs: number;
  httpStatus: number | null;
  code: string | null;
  /** Short headline, e.g. "Insufficient API credits". */
  message: string | null;
  /** Plain-language guidance shown under the headline. */
  explanation: string | null;
  /** Raw provider payload — only rendered behind a details toggle. */
  technicalDetails: string | null;
  diagnostics: AIDiagnostics;
  status: AIProviderStatus;
  canActivate: boolean;
}

export interface LeadEvent {
  id: string;
  campaignId: string;
  campaignRunId: string | null;
  leadId: string | null;
  status: string;
  message: string;
  payload: Record<string, unknown> | null;
  createdAt: string;
}

export interface LeadLog {
  lead: Lead;
  events: LeadEvent[];
}

export interface LiveLogsResponse {
  counters: {
    scraped: number;
    emailsFound: number;
    emailsSent: number;
    failed: number;
    skipped: number;
  };
  scraperRuns?: CampaignScraperRun[];
  campaignEvents: LeadEvent[];
  leadLogs: LeadLog[];
}

/** A model installed on the local runtime, as reported by Ollama. */
export interface LocalModel {
  name: string;
  sizeBytes: number | null;
  parameterSize: string | null;
  quantization: string | null;
  family: string | null;
  modifiedAt: string | null;
  /** Where its files are inside the runtime container. */
  files?: { blobPath: string | null; manifestPath: string | null };
}

export interface LocalAIStatus {
  configured: boolean;
  providerConfigId: string | null;
  selectedModel: string | null;
  recommendedModel: string | null;
  selectedModelIsHeavy: boolean;
  enabled: boolean;
  isDefault: boolean;
  runtime: {
    name: string;
    baseUrl: string;
    reachable: boolean;
    version: string | null;
    error: string | null;
    latencyMs: number;
  };
  models: LocalModel[];
  limits: { timeoutMs: number; maxConcurrency: number };
  /** Where the runtime keeps model files (inside its container, the Docker volume, and on the host). */
  storage?: {
    containerPath: string;
    blobsPath: string;
    manifestsPath: string;
    volume: string | null;
    dockerVolumePath: string | null;
    windowsPath: string | null;
    hostPath: string | null;
  };
}

export type ModelPullState = "QUEUED" | "RUNNING" | "RETRYING" | "COMPLETED" | "FAILED" | "CANCELLED";

/** A model download running on the server (Settings → Local AI). */
export interface ModelPull {
  id: string;
  model: string;
  state: ModelPullState;
  phase: string;
  completedBytes: number;
  totalBytes: number | null;
  percent: number | null;
  bytesPerSecond: number | null;
  etaSeconds: number | null;
  layers: { digest: string; totalBytes: number; completedBytes: number }[];
  attempt: number;
  maxAttempts: number;
  nextRetryAt: string | null;
  startedAt: string;
  updatedAt: string;
  finishedAt: string | null;
  error: string | null;
  logs: { at: string; level: "info" | "success" | "warning" | "error"; message: string }[];
}

export interface DiscoverySummary {
  discoveryMode: "apify" | "search_capture" | "lead_database";
  status: string;
  targetLeadCount: number;
  captures: number;
  organic: number;
  sponsored: number;
  skipped: number;
  merged: number;
  leads: number;
  crawlPending: number;
  crawled: number;
  crawlFailed: number;
  withEmail: number;
  withPhone: number;
  verifiedAdvertisers: number;
  adObservations: number;
}

export interface DiscoveryCapture {
  id: string;
  campaignRunId: string | null;
  query: string | null;
  pageUrl: string;
  capturedAt: string;
  organicCount: number;
  sponsoredCount: number;
  leadsCreated: number;
  leadsMerged: number;
  skippedCount: number;
  warning: string | null;
}

export interface DiscoveryAdvertiser {
  id: string;
  leadId: string | null;
  companyName: string | null;
  status: "VERIFIED" | "UNKNOWN" | "UNVERIFIED" | "NOT_FOUND" | "INACCESSIBLE";
  category: string;
  advertiserName: string | null;
  adHeadline: string | null;
  adDescription: string | null;
  displayUrl: string | null;
  landingPageUrl: string | null;
  domain: string | null;
  sourceQuery: string | null;
  verificationMethod: string;
  observedAt: string;
}

export interface LeadEvidence {
  lead: { id: string; duplicateOfLeadId: string | null; domain: string | null; scrapeStatus: string; source: string };
  sources: {
    id: string;
    sourceType: string;
    position: number;
    title: string | null;
    snippet: string | null;
    url: string | null;
    domain: string | null;
    outcome: string;
    skipReason: string | null;
    details: Record<string, unknown> | null;
    observedAt: string;
    captureId: string;
    query: string | null;
    pageUrl: string | null;
    capturedAt: string | null;
  }[];
  advertising: {
    id: string;
    status: string;
    category: string;
    advertiserName: string | null;
    adHeadline: string | null;
    adDescription: string | null;
    displayUrl: string | null;
    landingPageUrl: string | null;
    sourceQuery: string | null;
    verificationMethod: string;
    observedAt: string;
    hasEvidenceHtml: boolean;
    evidencePurgedAt: string | null;
  }[];
  crawls: {
    id: string;
    status: string;
    pagesCrawled: number;
    pages: { url: string; status: number | null; kind: string; rendered: boolean; error?: string }[] | null;
    error: string | null;
    startedAt: string;
    completedAt: string | null;
  }[];
  contacts: {
    id: string;
    type: string;
    value: string;
    normalized: string;
    sourcePage: string | null;
    extractionMethod: string;
    verificationStatus: string;
  }[];
  identityMatches: {
    id: string;
    leadId: string;
    matchedLeadId: string;
    score: number;
    signals: { signal: string; value: string; weight: number }[];
    decision: "MERGED" | "FLAGGED";
  }[];
  relatedLeads: { id: string; companyName: string; domain: string | null }[];
}

export interface AdEvidenceDetail {
  id: string;
  status: string;
  verificationMethod: string;
  sourceQuery: string | null;
  sourceUrl: string | null;
  observedAt: string;
  evidenceHtml: string | null;
  evidencePurgedAt: string | null;
}

export interface ExtensionTokenRecord {
  id: string;
  name: string;
  tokenPrefix: string;
  scopes: string[];
  createdBy: string | null;
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  replacedById: string | null;
  status: "ACTIVE" | "REVOKED" | "EXPIRED";
}

/* ---------------------------- Lead Database ---------------------------- */

export interface BusinessLeadRow {
  id: string;
  companyName: string;
  domain: string | null;
  website: string | null;
  email: string | null;
  emailType: string | null;
  emailStatus: string;
  phone: string | null;
  /** Published by the business as a wa.me / WhatsApp link. */
  whatsapp?: string | null;
  whatsappSource?: string | null;
  aiCategory?: string | null;
  /** Rule-based classification label ("Roofing Supplier", "Government website"). */
  businessLabel?: string | null;
  businessCategory?: string | null;
  city: string | null;
  state: string | null;
  country: string | null;
  countryCode: string | null;
  industry: string | null;
  category: string | null;
  leadScore: number | null;
  quality: "EXCELLENT" | "GOOD" | "AVERAGE" | "LOW" | null;
  confidence: number | null;
  status: "NEW" | "REVIEWED" | "REJECTED" | "DO_NOT_CONTACT";
  crawlStatus: string;
  duplicateOfId: string | null;
  firstDiscoveredAt: string;
  sources: string[];
  campaignCount: number;
  /** ADDED | DRAFTED | QUEUED | CONTACTED | REPLIED | UNSUBSCRIBED, or null when in no campaign. */
  campaignStatus?: string | null;
}

export interface BusinessLeadDetail {
  lead: BusinessLeadRow & {
    address: string | null;
    postalCode: string | null;
    description: string | null;
    contactPageUrl: string | null;
    aboutPageUrl: string | null;
    social: Record<string, string>;
    scoreBreakdown: Record<string, number> | null;
    emailRoleBased: boolean;
    phoneRaw: string | null;
    phoneCountry: string | null;
    crawlError: string | null;
    lastVerifiedAt: string | null;
    lastCrawledAt: string | null;
  };
  contacts: {
    id: string;
    type: string;
    value: string;
    normalized: string;
    sourcePage: string | null;
    extractionMethod: string;
    contactType: string | null;
    verificationStatus: string;
    validation: Record<string, unknown> | null;
    lastSeenAt: string | null;
  }[];
  sources: { id: string; sourceId: string; jobId: string; jobName: string | null; externalId: string; sourceUrl: string | null; outcome: string; matchScore: number | null; createdAt: string }[];
  crawls: { id: string; status: string; pagesCrawled: number; pages: { url: string; status: number | null; kind: string; error?: string }[] | null; error: string | null; startedAt: string; completedAt: string | null }[];
  matches: { id: string; businessLeadId: string; matchedBusinessLeadId: string; score: number; signals: { signal: string; value: string; weight: number }[]; decision: string }[];
  related: { id: string; companyName: string; domain: string | null }[];
  campaigns: { leadId: string; campaignId: string; campaignName: string; campaignStatus: string; testMode: boolean; emailStatus: string }[];
}

export interface DiscoveryJobStats {
  results?: number;
  skipped?: number;
  duplicates?: number;
  discovered?: number;
  crawled?: number;
  pendingCrawl?: number;
  failedUrls?: number;
  emails?: number;
  phones?: number;
  validLeads?: number;
  errors?: number;
  /** Scored and at/above the job's relevance threshold. */
  relevant?: number;
  /** Kept out of the job by the relevance filter. */
  irrelevant?: number;
  /** Found by following links from relevant sites. */
  viaLinks?: number;
  /** Qualification statuses (distinct leads). */
  qualified?: number;
  partiallyEnriched?: number;
  needsReview?: number;
  contactMissing?: number;
  crawlFailed?: number;
  /** Rejected after classification plus rejected before crawling. */
  rejected?: number;
}

export interface DiscoveryJob {
  id: string;
  name: string;
  status: "PENDING" | "QUEUED" | "RUNNING" | "PAUSED" | "COMPLETED" | "COMPLETED_WITH_WARNINGS" | "FAILED" | "CANCELLED";
  industry: string | null;
  category: string | null;
  keywords: string[];
  locations: { country?: string; countryCode?: string; state?: string; city?: string }[];
  sources: string[];
  targetLeadCount: number;
  minLeadScore: number;
  minRelevance?: number;
  expandLinks?: boolean;
  maxDepth: number;
  maxPagesPerDomain: number;
  stats: DiscoveryJobStats;
  warnings: string[];
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
}

export interface DiscoverySourceInfo {
  id: string;
  name: string;
  kind: string;
  enabled: boolean;
  configured: boolean;
  unavailableReason: string | null;
  requiredEnv: string[];
  rateLimit: string;
  attribution: string | null;
  terms: string;
  liveVerified: boolean;
  role: "discovery" | "enrichment";
  lastSuccessAt: string | null;
  lastErrorAt: string | null;
  lastError: string | null;
  totalRecords: number;
  errorCount: number;
  config?: Record<string, unknown>;
}

export interface AddToCampaignResult {
  campaignId: string;
  requested: number;
  added: number;
  alreadyInCampaign: number;
  skipped: { businessLeadId: string; reason: string }[];
}

export type CampaignChannel = "EMAIL" | "WHATSAPP" | "MULTI_CHANNEL";

export type WhatsAppStatus = "DISCONNECTED" | "CONNECTING" | "QR_READY" | "CONNECTED" | "RECONNECTING" | "LOGGED_OUT" | "ERROR";

export interface WhatsAppAccount {
  id: string;
  label: string;
  provider: "BAILEYS" | "CLOUD_API";
  phoneNumber: string | null;
  status: WhatsAppStatus;
  desiredState: "CONNECTED" | "DISCONNECTED";
  lastConnectedAt: string | null;
  lastDisconnectedAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  sessionHealthy: boolean;
  guardrails: WhatsAppGuardrailStatus | null;
  cloud: { phoneNumberId: string; templateName: string | null; templateLanguage: string | null; tokenSet: boolean } | null;
}

export interface WhatsAppGuardrailStatus {
  dailyCap: number;
  /** Days since this number was linked while it is still warming up; null once at the full cap. */
  warmupDay: number | null;
  sentToday: number;
  failStreak: number;
  sent24h: number;
  optOuts24h: number;
  pausedAt: string | null;
  pausedReason: string | null;
}

export interface WhatsAppGuardrailSettings {
  perMinute: number;
  maxPerDay: number;
  warmup: { untilDay: number; cap: number }[] | null;
  recipientCooldownDays: number;
  sendWindow: string | null;
  fallbackTimeZone: string;
  maxConsecutiveFailures: number;
  maxOptOutRate: number;
}

export type ConsentState = "OPTED_IN" | "OPTED_OUT" | "UNKNOWN";

export interface EmailReviewItem {
  leadId: string;
  companyName: string;
  email: string | null;
  website: string | null;
  subject: string | null;
  body: string | null;
  emailStatus: string;
  review: "PENDING" | "APPROVED" | "REJECTED" | null;
  reviewedBy: string | null;
  generatedAt: string | null;
  aiModel: string | null;
  lastError: string | null;
}

export interface WhatsAppReviewItem {
  id: string;
  leadId: string;
  companyName: string;
  website: string | null;
  recipient: string | null;
  body: string;
  status: string;
  edited: boolean;
  reviewedBy: string | null;
  error: string | null;
  sentAt: string | null;
  deliveredAt: string | null;
  readAt: string | null;
  generatedBy: string | null;
  testSend: boolean;
  consent: ConsentState;
}

export interface OutreachStats {
  channel: CampaignChannel;
  requireApproval: boolean;
  testMode: boolean;
  stats: {
    email: Record<"generated" | "pendingReview" | "approved" | "rejected" | "queued" | "sent" | "failed" | "replied" | "unsubscribed", number>;
    whatsapp: Record<"generated" | "pendingReview" | "approved" | "rejected" | "queued" | "sent" | "delivered" | "read" | "failed" | "optedOut" | "testSent" | "replied", number>;
  };
}

export interface WhatsAppEligibilityRow {
  leadId: string;
  companyName: string;
  whatsapp: string | null;
  phone: string | null;
  qualificationStatus: string;
  consent: ConsentState | null;
  eligible: boolean;
  reason: string | null;
}
