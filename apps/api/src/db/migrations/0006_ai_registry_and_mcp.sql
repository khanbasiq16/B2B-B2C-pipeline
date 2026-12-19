-- Multi-provider AI registry, per-feature routing, and MCP tool servers.
-- Additive: existing OPENAI / ANTHROPIC / GOOGLE provider rows are preserved
-- and the previously active provider becomes the default routing target.

ALTER TYPE "ai_provider" ADD VALUE IF NOT EXISTS 'DEEPSEEK';--> statement-breakpoint
ALTER TYPE "ai_provider" ADD VALUE IF NOT EXISTS 'GROQ';--> statement-breakpoint
ALTER TYPE "ai_provider" ADD VALUE IF NOT EXISTS 'OPENROUTER';--> statement-breakpoint
ALTER TYPE "ai_provider" ADD VALUE IF NOT EXISTS 'TOGETHER';--> statement-breakpoint
ALTER TYPE "ai_provider" ADD VALUE IF NOT EXISTS 'MISTRAL';--> statement-breakpoint
ALTER TYPE "ai_provider" ADD VALUE IF NOT EXISTS 'XAI';--> statement-breakpoint
ALTER TYPE "ai_provider" ADD VALUE IF NOT EXISTS 'OLLAMA';--> statement-breakpoint
ALTER TYPE "ai_provider" ADD VALUE IF NOT EXISTS 'OPENAI_COMPATIBLE';--> statement-breakpoint

ALTER TYPE "ai_feature" ADD VALUE IF NOT EXISTS 'LEAD_ANALYSIS';--> statement-breakpoint
ALTER TYPE "ai_feature" ADD VALUE IF NOT EXISTS 'LEAD_SCORING';--> statement-breakpoint
ALTER TYPE "ai_feature" ADD VALUE IF NOT EXISTS 'GENERAL_AI';--> statement-breakpoint

DO $$ BEGIN
  CREATE TYPE "ai_model_availability" AS ENUM (
    'AVAILABLE','NOT_TESTED','INVALID_KEY','MODEL_UNAVAILABLE',
    'BILLING_REQUIRED','RATE_LIMITED','OFFLINE','ERROR');
EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint

DO $$ BEGIN
  CREATE TYPE "ai_feature_key" AS ENUM (
    'LEAD_ANALYSIS','LEAD_QUALIFICATION','EMAIL_GENERATION','LEAD_SCORING','GENERAL_AI');
EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint

DO $$ BEGIN
  CREATE TYPE "mcp_transport" AS ENUM ('HTTP','STREAMABLE_HTTP','SSE','STDIO');
EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint

DO $$ BEGIN
  CREATE TYPE "mcp_approval_mode" AS ENUM ('AUTO','REQUIRE_APPROVAL','DISABLED');
EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint

ALTER TABLE "ai_provider_configs" ADD COLUMN IF NOT EXISTS "display_name" text;--> statement-breakpoint
ALTER TABLE "ai_provider_configs" ADD COLUMN IF NOT EXISTS "base_url" text;--> statement-breakpoint
ALTER TABLE "ai_provider_configs" ADD COLUMN IF NOT EXISTS "enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_provider_configs" ADD COLUMN IF NOT EXISTS "last_latency_ms" integer;--> statement-breakpoint

-- The API key is optional now: Ollama and some custom endpoints need none.
ALTER TABLE "ai_provider_configs" ALTER COLUMN "api_key_encrypted" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_provider_configs" ALTER COLUMN "api_key_last4" DROP NOT NULL;--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "ai_models" (
  "id" text PRIMARY KEY NOT NULL,
  "provider_config_id" text NOT NULL REFERENCES "ai_provider_configs"("id") ON DELETE cascade,
  "provider" "ai_provider" NOT NULL,
  "provider_model_id" text NOT NULL,
  "display_name" text NOT NULL,
  "enabled" boolean DEFAULT false NOT NULL,
  "context_window" integer,
  "max_output_tokens" integer,
  "supports_tools" boolean,
  "supports_vision" boolean,
  "supports_json" boolean,
  "prompt_cost_per_mtok" double precision,
  "completion_cost_per_mtok" double precision,
  "availability" "ai_model_availability" DEFAULT 'NOT_TESTED' NOT NULL,
  "last_tested_at" timestamp,
  "last_latency_ms" integer,
  "last_error" text,
  "metadata" jsonb,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ai_models_config_model_unique" ON "ai_models" ("provider_config_id","provider_model_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ai_models_enabled_idx" ON "ai_models" ("enabled");--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "ai_routing_configs" (
  "id" text PRIMARY KEY NOT NULL,
  "feature" "ai_feature_key" NOT NULL,
  "model_id" text REFERENCES "ai_models"("id") ON DELETE set null,
  "fallback_model_ids" jsonb,
  "enabled" boolean DEFAULT true NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ai_routing_configs_feature_unique" ON "ai_routing_configs" ("feature");--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "mcp_servers" (
  "id" text PRIMARY KEY NOT NULL,
  "name" text NOT NULL,
  "transport" "mcp_transport" NOT NULL,
  "url" text,
  "command" text,
  "args" jsonb,
  "auth_encrypted" text,
  "env_encrypted" text,
  "enabled" boolean DEFAULT true NOT NULL,
  "status" text DEFAULT 'NOT_TESTED' NOT NULL,
  "last_connected_at" timestamp,
  "last_error" text,
  "tool_count" integer DEFAULT 0 NOT NULL,
  "resource_count" integer DEFAULT 0 NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "mcp_servers_name_unique" ON "mcp_servers" ("name");--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "mcp_tools" (
  "id" text PRIMARY KEY NOT NULL,
  "server_id" text NOT NULL REFERENCES "mcp_servers"("id") ON DELETE cascade,
  "tool_name" text NOT NULL,
  "description" text,
  "input_schema" jsonb,
  "enabled" boolean DEFAULT false NOT NULL,
  "approval_mode" "mcp_approval_mode" DEFAULT 'REQUIRE_APPROVAL' NOT NULL,
  "allowed_features" jsonb,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "mcp_tools_server_tool_unique" ON "mcp_tools" ("server_id","tool_name");--> statement-breakpoint

-- Richer AI request log (spec 29): which model did the work, and did a
-- fallback step in? Existing rows keep their values.
ALTER TABLE "ai_usage_events" ADD COLUMN IF NOT EXISTS "model_id" text;--> statement-breakpoint
ALTER TABLE "ai_usage_events" ADD COLUMN IF NOT EXISTS "fallback_used" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_usage_events" ADD COLUMN IF NOT EXISTS "attempt" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_usage_events" ADD COLUMN IF NOT EXISTS "cost_usd" double precision;
