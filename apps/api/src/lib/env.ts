import "dotenv/config";

function required(name: string, fallback?: string): string {
  const v = process.env[name]?.trim() ?? fallback;
  if (v === undefined) {
    throw new Error(`Missing required env var: ${name}`);
  }
  return v;
}

function bool(name: string, fallback: boolean): boolean {
  const v = process.env[name]?.trim();
  if (v === undefined) return fallback;
  return v.toLowerCase() === "true" || v === "1";
}

function int(name: string, fallback: number): number {
  const v = process.env[name]?.trim();
  if (v === undefined) return fallback;
  const n = parseInt(v, 10);
  return Number.isNaN(n) ? fallback : n;
}

function num(name: string, fallback: number): number {
  const v = process.env[name]?.trim();
  if (v === undefined) return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function str(name: string, fallback = ""): string {
  return (process.env[name] ?? fallback).trim();
}

export const env = {
  DATABASE_URL: required("DATABASE_URL"),
  REDIS_URL: required("REDIS_URL", "redis://localhost:6379"),

  APIFY_API_TOKEN: str("APIFY_API_TOKEN"),
  APIFY_ACTOR_ID: str("APIFY_ACTOR_ID", "compass/crawler-google-places"),
  SCRAPER_CONFIG_ENCRYPTION_KEY: str("SCRAPER_CONFIG_ENCRYPTION_KEY"),
  MAX_CONCURRENT_SCRAPERS: int("MAX_CONCURRENT_SCRAPERS", 3),
  SCRAPE_OVERFETCH_PERCENT: int("SCRAPE_OVERFETCH_PERCENT", 25),
  SCRAPE_OVERFETCH_MIN: int("SCRAPE_OVERFETCH_MIN", 10),
  SCRAPE_OVERFETCH_MAX_EXTRA: int("SCRAPE_OVERFETCH_MAX_EXTRA", 100),
  SCRAPE_TOP_UP_MAX_ATTEMPTS: int("SCRAPE_TOP_UP_MAX_ATTEMPTS", 4),

  ANTHROPIC_API_KEY: str("ANTHROPIC_API_KEY"),
  ANTHROPIC_WORKSPACE_ID: str("ANTHROPIC_WORKSPACE_ID"),
  ANTHROPIC_MODEL: str("ANTHROPIC_MODEL", "claude-sonnet-4-5-20250929"),

  // Local LLM runtime. The service name (not localhost) is the correct default
  // inside Docker; a host-run API can override it to http://localhost:11434.
  OLLAMA_BASE_URL: str("OLLAMA_BASE_URL", "http://ollama:11434"),
  /** Where Ollama keeps models inside its container (shown on Settings → Local AI). */
  OLLAMA_MODELS_DIR: str("OLLAMA_MODELS_DIR", "/root/.ollama/models"),
  /** Docker volume holding the models (docker-compose sets it from the project name). Empty when not run by compose. */
  OLLAMA_MODELS_VOLUME: str("OLLAMA_MODELS_VOLUME", ""),
  /** Optional: the same folder as seen from the host, if you know it (overrides the Docker Desktop guess). */
  OLLAMA_MODELS_HOST_PATH: str("OLLAMA_MODELS_HOST_PATH", ""),
  // Local models are far slower than hosted APIs, especially on CPU — a cloud
  // -sized timeout would abort perfectly healthy generations.
  LOCAL_LLM_TIMEOUT_MS: int("LOCAL_LLM_TIMEOUT_MS", 180_000),
  // A local runtime has finite RAM/VRAM. Firing every queued lead at it at once
  // causes thrashing or OOM, so requests queue instead.
  LOCAL_LLM_MAX_CONCURRENCY: int("LOCAL_LLM_MAX_CONCURRENCY", 2),
  // Keep local prompts bounded. Many local models default to a larger context
  // than this app needs, which slows CPU inference for no useful gain.
  LOCAL_LLM_NUM_CTX: int("LOCAL_LLM_NUM_CTX", 4096),
  // Optional hardware tuning. Leave unset/0 and Ollama will choose.
  LOCAL_LLM_NUM_THREAD: int("LOCAL_LLM_NUM_THREAD", 0),
  LOCAL_LLM_KEEP_ALIVE: str("LOCAL_LLM_KEEP_ALIVE", "10m"),

  // Global send-safety switch. When true no email provider is ever called:
  // sends are simulated (lead marked SENT with isTestSend = true and a
  // TEST_SEND event). New campaigns also inherit it as their testMode flag.
  TEST_MODE: bool("TEST_MODE", false),

  // Custom website crawler (discovery engine).
  CRAWLER_USER_AGENT: str(
    "CRAWLER_USER_AGENT",
    "LeadDiscoveryBot/1.0 (+business contact discovery; respects robots.txt)"
  ),
  CRAWLER_MAX_DEPTH: int("CRAWLER_MAX_DEPTH", 2),
  CRAWLER_MAX_PAGES_PER_DOMAIN: int("CRAWLER_MAX_PAGES_PER_DOMAIN", 8),
  CRAWLER_REQUEST_TIMEOUT_MS: int("CRAWLER_REQUEST_TIMEOUT_MS", 15_000),
  CRAWLER_MAX_HTML_BYTES: int("CRAWLER_MAX_HTML_BYTES", 2_000_000),
  CRAWLER_DELAY_MS: int("CRAWLER_DELAY_MS", 1_500),
  CRAWLER_CONCURRENCY: int("CRAWLER_CONCURRENCY", 5),
  CRAWLER_BROWSER_FALLBACK: bool("CRAWLER_BROWSER_FALLBACK", true),
  // SSRF guard: private/loopback/link-local/metadata addresses are refused
  // unless this is true (only for local tests and fixtures).
  CRAWLER_ALLOW_PRIVATE_HOSTS: bool("CRAWLER_ALLOW_PRIVATE_HOSTS", false),

  // Multi-source discovery (Lead Database).
  SEARCH_PROVIDER: str("SEARCH_PROVIDER", ""),
  SEARCH_PROVIDER_API_KEY: str("SEARCH_PROVIDER_API_KEY"),
  OVERPASS_API_URL: str("OVERPASS_API_URL", "https://overpass-api.de/api/interpreter"),
  OVERPASS_MIN_INTERVAL_MS: int("OVERPASS_MIN_INTERVAL_MS", 5_000),
  INSTAGRAM_ACCESS_TOKEN: str("INSTAGRAM_ACCESS_TOKEN"),
  INSTAGRAM_BUSINESS_ACCOUNT_ID: str("INSTAGRAM_BUSINESS_ACCOUNT_ID"),
  META_GRAPH_API_VERSION: str("META_GRAPH_API_VERSION", "v21.0"),
  DISCOVERY_MAX_LEADS_PER_JOB: int("DISCOVERY_MAX_LEADS_PER_JOB", 2_000),
  DISCOVERY_SOURCE_CONCURRENCY: int("DISCOVERY_SOURCE_CONCURRENCY", 2),
  DISCOVERY_RECRAWL_DAYS: int("DISCOVERY_RECRAWL_DAYS", 7),
  EMAIL_VALIDATION_ENABLED: bool("EMAIL_VALIDATION_ENABLED", true),
  LEAD_SCORING_ENABLED: bool("LEAD_SCORING_ENABLED", true),
  // Optional JSON of weight overrides, e.g. {"phone":15,"mx":5}
  LEAD_SCORING_WEIGHTS: str("LEAD_SCORING_WEIGHTS"),

  // Evidence/crawl retention. Off by default; when on, dry-run by default.
  RETENTION_ENABLED: bool("RETENTION_ENABLED", false),
  RETENTION_DRY_RUN: bool("RETENTION_DRY_RUN", true),
  RETENTION_INTERVAL_HOURS: int("RETENTION_INTERVAL_HOURS", 24),
  RETENTION_EVIDENCE_HTML_DAYS: int("RETENTION_EVIDENCE_HTML_DAYS", 90),
  RETENTION_CRAWL_PAGES_DAYS: int("RETENTION_CRAWL_PAGES_DAYS", 90),
  RETENTION_CRAWL_HISTORY_DAYS: int("RETENTION_CRAWL_HISTORY_DAYS", 180),

  // Chrome-extension endpoint rate limits (per token, per minute).
  EXTENSION_CAPTURES_PER_MINUTE: int("EXTENSION_CAPTURES_PER_MINUTE", 30),
  EXTENSION_READS_PER_MINUTE: int("EXTENSION_READS_PER_MINUTE", 120),

  EMAIL_PROVIDER: str("EMAIL_PROVIDER", "smtp") as "smtp",
  EMAIL_API_KEY: str("EMAIL_API_KEY"),
  EMAIL_FROM_NAME: str("EMAIL_FROM_NAME", "Outreach"),
  SENDER_NAME: str("SENDER_NAME", str("EMAIL_FROM_NAME", "Alex")),
  EMAIL_FROM_ADDRESS: str("EMAIL_FROM_ADDRESS", "outreach@example.com"),
  EMAIL_REPLY_TO: str("EMAIL_REPLY_TO"),
  SENDER_PHYSICAL_ADDRESS: str("SENDER_PHYSICAL_ADDRESS"),

  SES_REGION: str("SES_REGION", "us-east-1"),
  MAILGUN_DOMAIN: str("MAILGUN_DOMAIN"),
  SMTP_HOST: str("SMTP_HOST"),
  SMTP_PORT: int("SMTP_PORT", 587),
  SMTP_USER: str("SMTP_USER"),
  SMTP_PASS: str("SMTP_PASS"),
  SMTP_SECURE: bool("SMTP_SECURE", false),

  INGEST_BATCH_SIZE: int("INGEST_BATCH_SIZE", 200),
  QUALIFY_CONCURRENCY: int("QUALIFY_CONCURRENCY", 15),
  EMAIL_GEN_CONCURRENCY: int("EMAIL_GEN_CONCURRENCY", 5),
  EMAIL_BATCH_SIZE: int("EMAIL_BATCH_SIZE", 25),
  EMAIL_SEND_DELAY_MS: int("EMAIL_SEND_DELAY_MS", 2000),
  MAX_EMAILS_PER_DAY: int("MAX_EMAILS_PER_DAY", 250),

  ADMIN_USERNAME: str("ADMIN_USERNAME", "admin"),
  ADMIN_PASSWORD: str("ADMIN_PASSWORD", "change-me"),
  SESSION_SECRET: str("SESSION_SECRET", "change-me-too"),
  ADMIN_API_TOKEN: str("ADMIN_API_TOKEN"),

  APP_BASE_URL: str("APP_BASE_URL", "http://localhost:4000"),
  API_PORT: int("API_PORT", 4000),

  // WhatsApp outreach (optional). Baileys is an unofficial linked-device client;
  // the WhatsApp Business Cloud API is the supported production option.
  WHATSAPP_ENABLED: bool("WHATSAPP_ENABLED", true),
  WHATSAPP_ALLOW_BAILEYS: bool("WHATSAPP_ALLOW_BAILEYS", true),
  /** Fixed per-account throughput cap (messages per minute). A platform rate limit, not randomized. */
  WHATSAPP_SEND_PER_MINUTE: int("WHATSAPP_SEND_PER_MINUTE", 6),
  WHATSAPP_MAX_PER_DAY: int("WHATSAPP_MAX_PER_DAY", 100),
  // ---- Sending guardrails (lower volume and stop early; no evasion techniques) ----
  /** New linked numbers start with a small daily cap that grows over two weeks. */
  WHATSAPP_WARMUP: bool("WHATSAPP_WARMUP", true),
  /** A number that already got a message in this many days is not messaged again unless it replied. 0 = off. */
  WHATSAPP_RECIPIENT_COOLDOWN_DAYS: int("WHATSAPP_RECIPIENT_COOLDOWN_DAYS", 7),
  /** Local hours (recipient's country time zone) when messages may go out, "HH:MM-HH:MM"; empty = any time. */
  WHATSAPP_SEND_WINDOW: str("WHATSAPP_SEND_WINDOW", "09:00-20:00"),
  /** Time zone used when the recipient's country has no known zone. */
  WHATSAPP_SEND_TIMEZONE: str("WHATSAPP_SEND_TIMEZONE", "UTC"),
  /** Circuit breaker: pause the account after this many failed sends in a row. */
  WHATSAPP_MAX_CONSECUTIVE_FAILURES: int("WHATSAPP_MAX_CONSECUTIVE_FAILURES", 3),
  /** Circuit breaker: pause when opt-outs in 24 h reach this share of messages sent (needs at least 3 opt-outs). */
  WHATSAPP_MAX_OPTOUT_RATE: num("WHATSAPP_MAX_OPTOUT_RATE", 0.05),
  WHATSAPP_CLOUD_API_VERSION: str("WHATSAPP_CLOUD_API_VERSION", "v21.0"),
  WHATSAPP_CLOUD_API_BASE: str("WHATSAPP_CLOUD_API_BASE", "https://graph.facebook.com"),
};
