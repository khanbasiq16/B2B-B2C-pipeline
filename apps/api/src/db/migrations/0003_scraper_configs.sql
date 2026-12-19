CREATE TABLE IF NOT EXISTS "scraper_configs" (
  "id" text PRIMARY KEY NOT NULL,
  "name" text NOT NULL,
  "provider" text DEFAULT 'apify' NOT NULL,
  "actor_id" text NOT NULL,
  "actor_type" text DEFAULT 'custom' NOT NULL,
  "description" text,
  "api_token_encrypted" text,
  "is_active" boolean DEFAULT false NOT NULL,
  "status" text DEFAULT 'Not Tested' NOT NULL,
  "capabilities" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "input_schema_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "output_mapping_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "last_tested_at" timestamp,
  "last_error" text,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "scraper_configs_active_idx" ON "scraper_configs" USING btree ("is_active");
CREATE INDEX IF NOT EXISTS "scraper_configs_provider_idx" ON "scraper_configs" USING btree ("provider");

ALTER TABLE "campaigns" ADD COLUMN IF NOT EXISTS "scraper_config_id" text;
ALTER TABLE "campaigns" ADD COLUMN IF NOT EXISTS "source_provider" text;
ALTER TABLE "campaigns" ADD COLUMN IF NOT EXISTS "source_scraper" text;
ALTER TABLE "campaigns" ADD COLUMN IF NOT EXISTS "source_actor_id" text;

ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "source_provider" text;
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "source_scraper" text;
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "source_actor_id" text;
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "source_run_id" text;

UPDATE "campaigns"
SET "source_provider" = COALESCE("source_provider", 'Apify'),
    "source_scraper" = COALESCE("source_scraper", 'Environment fallback'),
    "source_actor_id" = COALESCE("source_actor_id", "apify_run_id")
WHERE "source_provider" IS NULL OR "source_scraper" IS NULL;

UPDATE "leads"
SET "source_provider" = COALESCE("source_provider", 'Apify'),
    "source_scraper" = COALESCE("source_scraper", "source"),
    "source_run_id" = COALESCE("source_run_id", NULL)
WHERE "source_provider" IS NULL OR "source_scraper" IS NULL;
