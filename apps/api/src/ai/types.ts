/**
 * Provider-agnostic AI contract. Business logic (email generation, lead
 * qualification) talks only to these types — it never learns which vendor ran
 * the request.
 */

export type AIProviderName =
  | "OPENAI"
  | "ANTHROPIC"
  | "GOOGLE"
  | "DEEPSEEK"
  | "GROQ"
  | "OPENROUTER"
  | "TOGETHER"
  | "MISTRAL"
  | "XAI"
  | "OLLAMA"
  | "OPENAI_COMPATIBLE";

export const AI_PROVIDERS: AIProviderName[] = [
  "OPENAI", "ANTHROPIC", "GOOGLE", "DEEPSEEK", "GROQ",
  "OPENROUTER", "TOGETHER", "MISTRAL", "XAI", "OLLAMA", "OPENAI_COMPATIBLE",
];

export const AI_PROVIDER_LABELS: Record<AIProviderName, string> = {
  OPENAI: "OpenAI",
  ANTHROPIC: "Anthropic",
  GOOGLE: "Google Gemini",
  DEEPSEEK: "DeepSeek",
  GROQ: "Groq",
  OPENROUTER: "OpenRouter",
  TOGETHER: "Together AI",
  MISTRAL: "Mistral",
  XAI: "xAI",
  OLLAMA: "Ollama",
  OPENAI_COMPATIBLE: "Custom OpenAI-Compatible",
};

/** Which pipeline job is asking for a completion. */
export type AIFeatureKey =
  | "LEAD_ANALYSIS"
  | "LEAD_QUALIFICATION"
  | "EMAIL_GENERATION"
  | "LEAD_SCORING"
  | "GENERAL_AI";

export const AI_FEATURES: AIFeatureKey[] = [
  "LEAD_ANALYSIS", "LEAD_QUALIFICATION", "EMAIL_GENERATION", "LEAD_SCORING", "GENERAL_AI",
];

export const AI_FEATURE_LABELS: Record<AIFeatureKey, string> = {
  LEAD_ANALYSIS: "Lead Analysis",
  LEAD_QUALIFICATION: "Lead Qualification",
  EMAIL_GENERATION: "Email Generation",
  LEAD_SCORING: "Lead Scoring",
  GENERAL_AI: "General AI",
};

/**
 * What we know about one model, normalized across providers. Every field is
 * optional on purpose: we populate ONLY what the provider actually told us.
 * Nothing here is inferred, and pricing is never assumed.
 */
export interface AIModelInfo {
  providerModelId: string;
  displayName: string;
  contextWindow?: number | null;
  maxOutputTokens?: number | null;
  supportsTools?: boolean | null;
  supportsVision?: boolean | null;
  supportsJson?: boolean | null;
  /** Cost per 1M input/output tokens, only when the provider reports it. */
  promptCostPerMTok?: number | null;
  completionCostPerMTok?: number | null;
  /** True only when the provider explicitly reports zero cost. */
  isFree?: boolean | null;
  /** Raw provider metadata, kept for display. Never contains secrets. */
  raw?: Record<string, unknown> | null;
}

/** How a model's cost is described in the UI. Never guessed. */
export type PricingTier = "FREE" | "LOW_COST" | "PAID" | "LOCAL" | "UNKNOWN";

/** Normalized failure reasons, stable across every provider. */
export type AIErrorCode =
  | "AI_PROVIDER_AUTH_ERROR"
  | "AI_PROVIDER_CREDIT_ERROR"
  | "AI_PROVIDER_SPEND_LIMIT"
  | "AI_PROVIDER_RATE_LIMIT"
  | "AI_MODEL_NOT_FOUND"
  | "AI_PROVIDER_WORKSPACE_ERROR"
  | "AI_PROVIDER_CONFIG_REQUIRED"
  | "AI_PROVIDER_PERMISSION_DENIED"
  | "AI_PROVIDER_BAD_REQUEST"
  | "AI_PROVIDER_TIMEOUT"
  | "AI_PROVIDER_NETWORK_ERROR"
  | "AI_PROVIDER_UNAVAILABLE"
  | "AI_INVALID_RESPONSE"
  | "AI_NOT_CONFIGURED";

/** Billing/quota problems are real account state — never retry them. */
export const NON_RETRYABLE_CODES: AIErrorCode[] = [
  "AI_PROVIDER_AUTH_ERROR",
  "AI_PROVIDER_CREDIT_ERROR",
  "AI_PROVIDER_SPEND_LIMIT",
  "AI_MODEL_NOT_FOUND",
  "AI_PROVIDER_WORKSPACE_ERROR",
  "AI_PROVIDER_CONFIG_REQUIRED",
  "AI_PROVIDER_PERMISSION_DENIED",
  "AI_PROVIDER_BAD_REQUEST",
];

/** Health shown on a provider card. Mirrors the DB enum. */
/** Per-model availability, mirrors the DB enum. */
export type AIModelAvailability =
  | "AVAILABLE"
  | "NOT_TESTED"
  | "INVALID_KEY"
  | "MODEL_UNAVAILABLE"
  | "BILLING_REQUIRED"
  | "RATE_LIMITED"
  | "OFFLINE"
  | "ERROR";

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

/**
 * Per-check outcome of a connection test. `unknown` means the provider gave us
 * no way to determine it — we never claim a check passed without evidence.
 */
export type DiagnosticState = "pass" | "fail" | "unknown";

export interface TestDiagnostics {
  /** Is the API key itself accepted? */
  authentication: DiagnosticState;
  /** Is the configured model visible/usable on this account? */
  modelAccess: DiagnosticState;
  /** Can the account actually spend on a request? */
  billing: DiagnosticState;
  /** Provider-specific setup, e.g. Anthropic workspace. */
  configuration: DiagnosticState;
}

/** Which part of the pipeline asked for the completion (audit trail). */
export type AIFeature = "LEAD_QUALIFICATION" | "EMAIL_GENERATION" | "CONNECTION_TEST";

export class AIProviderError extends Error {
  readonly code: AIErrorCode;
  readonly provider: AIProviderName;
  readonly model: string;
  /** Verbatim provider message, so the UI can show the real reason. */
  readonly providerMessage: string;
  readonly status?: number;

  constructor(input: {
    code: AIErrorCode;
    provider: AIProviderName;
    model: string;
    providerMessage: string;
    status?: number;
  }) {
    super(`${input.code}: ${input.providerMessage}`);
    this.name = "AIProviderError";
    this.code = input.code;
    this.provider = input.provider;
    this.model = input.model;
    this.providerMessage = input.providerMessage;
    this.status = input.status;
  }
}

/** Short headline for each code. */
export const AI_ERROR_MESSAGES: Record<AIErrorCode, string> = {
  AI_PROVIDER_AUTH_ERROR: "Invalid API key",
  AI_PROVIDER_CREDIT_ERROR: "Insufficient API credits",
  AI_PROVIDER_SPEND_LIMIT: "Spend limit reached",
  AI_PROVIDER_RATE_LIMIT: "Rate limit exceeded",
  AI_MODEL_NOT_FOUND: "Model not available",
  AI_PROVIDER_WORKSPACE_ERROR: "Workspace configuration is invalid",
  AI_PROVIDER_CONFIG_REQUIRED: "Additional configuration required",
  AI_PROVIDER_PERMISSION_DENIED: "Permission denied",
  AI_PROVIDER_BAD_REQUEST: "Provider rejected the request",
  AI_PROVIDER_TIMEOUT: "Request timed out",
  AI_PROVIDER_NETWORK_ERROR: "Could not reach the provider",
  AI_PROVIDER_UNAVAILABLE: "Provider unavailable",
  AI_INVALID_RESPONSE: "Provider returned an unusable response",
  AI_NOT_CONFIGURED: "No AI provider configured",
};

/** Plain-language explanation shown on the card instead of raw provider JSON. */
export const AI_ERROR_EXPLANATIONS: Record<AIErrorCode, string> = {
  AI_PROVIDER_AUTH_ERROR: "The API key was rejected. Generate a new key and save it again.",
  AI_PROVIDER_CREDIT_ERROR:
    "The API key is valid, but the account has no credits available. Add billing credit with the provider to continue.",
  AI_PROVIDER_SPEND_LIMIT:
    "The API key is valid, but a configured spend limit has been reached. Raise the limit with the provider.",
  AI_PROVIDER_RATE_LIMIT: "Too many requests were sent recently. Try again shortly.",
  AI_MODEL_NOT_FOUND:
    "The selected model is not available to this account. Fetch the latest models and pick one that is listed.",
  AI_PROVIDER_WORKSPACE_ERROR:
    "The request references a workspace that does not exist or is not accessible with this key. Enter the workspace ID this key belongs to, or use a key that is not workspace-scoped.",
  AI_PROVIDER_CONFIG_REQUIRED:
    "This key needs extra configuration before it can be used. See the technical details for what the provider requires.",
  AI_PROVIDER_PERMISSION_DENIED: "This key is not permitted to perform this operation.",
  AI_PROVIDER_BAD_REQUEST: "The provider rejected the request as malformed.",
  AI_PROVIDER_TIMEOUT: "The provider did not respond in time.",
  AI_PROVIDER_NETWORK_ERROR: "The provider could not be reached from this server.",
  AI_PROVIDER_UNAVAILABLE: "The provider is currently unavailable.",
  AI_INVALID_RESPONSE: "The provider replied in an unexpected format.",
  AI_NOT_CONFIGURED: "No AI provider has been configured yet.",
};

/** Maps a normalized error onto the status stored on the provider card. */
export const AI_ERROR_TO_STATUS: Record<AIErrorCode, AIProviderStatus> = {
  AI_PROVIDER_AUTH_ERROR: "AUTH_ERROR",
  AI_PROVIDER_CREDIT_ERROR: "INSUFFICIENT_CREDITS",
  AI_PROVIDER_SPEND_LIMIT: "INSUFFICIENT_CREDITS",
  AI_PROVIDER_RATE_LIMIT: "RATE_LIMIT",
  AI_MODEL_NOT_FOUND: "MODEL_NOT_FOUND",
  AI_PROVIDER_WORKSPACE_ERROR: "WORKSPACE_ERROR",
  AI_PROVIDER_CONFIG_REQUIRED: "CONFIG_REQUIRED",
  AI_PROVIDER_PERMISSION_DENIED: "PERMISSION_ERROR",
  AI_PROVIDER_BAD_REQUEST: "ERROR",
  AI_PROVIDER_TIMEOUT: "ERROR",
  AI_PROVIDER_NETWORK_ERROR: "ERROR",
  AI_PROVIDER_UNAVAILABLE: "ERROR",
  AI_INVALID_RESPONSE: "ERROR",
  AI_NOT_CONFIGURED: "NOT_TESTED",
};

/**
 * Statuses that mean "this provider cannot serve requests right now".
 * Activation is blocked for these — a broken provider must not go live.
 */
export const BLOCKING_STATUSES: AIProviderStatus[] = [
  "AUTH_ERROR",
  "MODEL_NOT_FOUND",
  "WORKSPACE_ERROR",
  "CONFIG_REQUIRED",
  "PERMISSION_ERROR",
];

export interface AIMessage {
  role: "user" | "assistant";
  content: string;
}

export interface AIRequest {
  system?: string;
  messages: AIMessage[];
  model: string;
  temperature?: number;
  maxTokens?: number;
  /** Ask the provider for JSON. Adapters use each vendor's native JSON mode. */
  json?: boolean;
}

export interface AIUsage {
  inputTokens?: number;
  outputTokens?: number;
}

export interface AIResponse {
  text: string;
  provider: AIProviderName;
  model: string;
  usage?: AIUsage;
  requestId?: string;
  latencyMs: number;
}

/** Everything an adapter needs to talk to its vendor. Key is already decrypted. */
export interface ResolvedAIConfig {
  provider: AIProviderName;
  apiKey: string;
  model: string;
  extra?: Record<string, unknown> | null;
  /** True when this came from env vars rather than an activated DB row. */
  fromEnvFallback?: boolean;
}

export interface TestResult {
  ok: boolean;
  provider: AIProviderName;
  model: string;
  latencyMs: number;
  code?: AIErrorCode;
  /** Normalized headline, e.g. "Insufficient API credits". */
  message?: string;
  /** Raw provider text — kept server-side / behind a details toggle, never the headline. */
  providerMessage?: string;
  /** HTTP status the provider returned, when there was one. */
  httpStatus?: number;
  diagnostics: TestDiagnostics;
}

export const UNKNOWN_DIAGNOSTICS: TestDiagnostics = {
  authentication: "unknown",
  modelAccess: "unknown",
  billing: "unknown",
  configuration: "unknown",
};

export interface AIProviderAdapter {
  readonly name: AIProviderName;
  generate(config: ResolvedAIConfig, request: AIRequest): Promise<AIResponse>;
  testConnection(config: ResolvedAIConfig): Promise<TestResult>;
  /**
   * Live model list from the vendor. `config` carries base URL / headers for
   * self-hosted and OpenAI-compatible endpoints.
   */
  listModels(apiKey: string, config?: ResolvedAIConfig): Promise<AIModelInfo[]>;
}
