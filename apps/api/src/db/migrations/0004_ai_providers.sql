-- AI provider configuration, usage audit, and per-stage lead failure tracking.

DO $$ BEGIN
  CREATE TYPE "ai_provider" AS ENUM ('OPENAI', 'ANTHROPIC', 'GOOGLE');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint

DO $$ BEGIN
  CREATE TYPE "ai_provider_status" AS ENUM ('NOT_TESTED', 'CONNECTED', 'AUTH_ERROR', 'INSUFFICIENT_CREDITS', 'MODEL_NOT_FOUND', 'RATE_LIMIT', 'ERROR');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint

DO $$ BEGIN
  CREATE TYPE "ai_feature" AS ENUM ('LEAD_QUALIFICATION', 'EMAIL_GENERATION', 'CONNECTION_TEST');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint

DO $$ BEGIN
  CREATE TYPE "lead_failure_stage" AS ENUM ('SCRAPING_FAILED', 'EMAIL_DISCOVERY_FAILED', 'AI_ANALYSIS_FAILED', 'AI_EMAIL_GENERATION_FAILED', 'SMTP_SEND_FAILED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "ai_provider_configs" (
  "id" text PRIMARY KEY NOT NULL,
  "provider" "ai_provider" NOT NULL,
  "api_key_encrypted" text NOT NULL,
  "api_key_last4" text NOT NULL,
  "model" text NOT NULL,
  "extra_config" jsonb,
  "is_active" boolean DEFAULT false NOT NULL,
  "status" "ai_provider_status" DEFAULT 'NOT_TESTED' NOT NULL,
  "last_tested_at" timestamp,
  "last_error" text,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "ai_provider_configs_provider_unique" ON "ai_provider_configs" ("provider");--> statement-breakpoint

-- Database-enforced guarantee that only one provider is ever globally active.
CREATE UNIQUE INDEX IF NOT EXISTS "ai_provider_configs_single_active" ON "ai_provider_configs" ("is_active") WHERE "is_active";--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "ai_usage_events" (
  "id" text PRIMARY KEY NOT NULL,
  "provider" "ai_provider" NOT NULL,
  "model" text NOT NULL,
  "feature" "ai_feature" NOT NULL,
  "success" boolean NOT NULL,
  "error_code" text,
  "input_tokens" integer,
  "output_tokens" integer,
  "latency_ms" integer,
  "lead_id" text,
  "campaign_id" text,
  "created_at" timestamp DEFAULT now() NOT NULL
);--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "ai_usage_events_created_at_idx" ON "ai_usage_events" ("created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ai_usage_events_feature_idx" ON "ai_usage_events" ("feature");--> statement-breakpoint

ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "failure_stage" "lead_failure_stage";--> statement-breakpoint

-- Backfill: existing FAILED email rows were all written by the generate/send
-- path. Anything with a recorded SMTP response genuinely failed at delivery;
-- everything else failed during AI generation and was mislabelled until now.
UPDATE "leads"
SET "failure_stage" = CASE
  WHEN "smtp_response" IS NOT NULL THEN 'SMTP_SEND_FAILED'::"lead_failure_stage"
  ELSE 'AI_EMAIL_GENERATION_FAILED'::"lead_failure_stage"
END
WHERE "email_status" = 'FAILED' AND "failure_stage" IS NULL;
