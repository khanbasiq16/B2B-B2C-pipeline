ALTER TYPE "campaign_status" ADD VALUE IF NOT EXISTS 'COMPLETED_WITH_WARNINGS';

ALTER TABLE "campaigns" ADD COLUMN IF NOT EXISTS "scraper_config_ids" jsonb;
ALTER TABLE "campaigns" ADD COLUMN IF NOT EXISTS "lead_limit_mode" text DEFAULT 'total_campaign' NOT NULL;

UPDATE "campaigns"
SET "scraper_config_ids" = CASE
  WHEN "scraper_config_id" IS NOT NULL THEN jsonb_build_array("scraper_config_id")
  ELSE NULL
END
WHERE "scraper_config_ids" IS NULL;

ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "lead_sources" jsonb;

UPDATE "leads"
SET "lead_sources" = jsonb_build_array(jsonb_build_object(
  'scraperConfigId', NULL,
  'scraperName', COALESCE("source_scraper", "source", 'Legacy source'),
  'provider', COALESCE("source_provider", 'Apify'),
  'actorId', COALESCE("source_actor_id", ''),
  'runId', "source_run_id",
  'discoveredAt', COALESCE("created_at", now())
))
WHERE "lead_sources" IS NULL
  AND ("source_scraper" IS NOT NULL OR "source_provider" IS NOT NULL OR "source_run_id" IS NOT NULL);

CREATE TABLE IF NOT EXISTS "campaign_scraper_runs" (
  "id" text PRIMARY KEY NOT NULL,
  "campaign_id" text NOT NULL REFERENCES "campaigns"("id") ON DELETE CASCADE,
  "scraper_config_id" text,
  "scraper_name" text NOT NULL,
  "provider" text DEFAULT 'apify' NOT NULL,
  "actor_id" text NOT NULL,
  "status" text DEFAULT 'PENDING' NOT NULL,
  "run_id" text,
  "dataset_id" text,
  "apify_status" text,
  "input_json" jsonb,
  "ingest_cursor" integer DEFAULT 0 NOT NULL,
  "ingest_completed" boolean DEFAULT false NOT NULL,
  "leads_returned" integer DEFAULT 0 NOT NULL,
  "unique_leads_added" integer DEFAULT 0 NOT NULL,
  "duplicates_merged" integer DEFAULT 0 NOT NULL,
  "error" text,
  "started_at" timestamp,
  "completed_at" timestamp,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "campaign_scraper_runs_campaign_idx" ON "campaign_scraper_runs" USING btree ("campaign_id");
CREATE INDEX IF NOT EXISTS "campaign_scraper_runs_status_idx" ON "campaign_scraper_runs" USING btree ("status");
CREATE INDEX IF NOT EXISTS "campaign_scraper_runs_run_idx" ON "campaign_scraper_runs" USING btree ("run_id");
