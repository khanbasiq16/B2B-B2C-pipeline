DO $$ BEGIN
 ALTER TYPE "campaign_status" ADD VALUE IF NOT EXISTS 'COMPLETED_WITH_WARNINGS';
END $$;--> statement-breakpoint

ALTER TABLE "campaigns" ADD COLUMN IF NOT EXISTS "description" text;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN IF NOT EXISTS "search_keywords" jsonb;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN IF NOT EXISTS "email_subject_template" text;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN IF NOT EXISTS "email_body_template" text;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN IF NOT EXISTS "sender_name" text;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN IF NOT EXISTS "current_campaign_run_id" text;--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "campaign_runs" (
  "id" text PRIMARY KEY NOT NULL,
  "campaign_id" text NOT NULL,
  "run_number" integer NOT NULL,
  "run_uid" text NOT NULL,
  "status" "campaign_status" DEFAULT 'DRAFT' NOT NULL,
  "config_snapshot" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "leads_requested" integer DEFAULT 0 NOT NULL,
  "leads_found" integer DEFAULT 0 NOT NULL,
  "valid_emails" integer DEFAULT 0 NOT NULL,
  "emails_sent" integer DEFAULT 0 NOT NULL,
  "emails_failed" integer DEFAULT 0 NOT NULL,
  "emails_bounced" integer DEFAULT 0 NOT NULL,
  "replies" integer DEFAULT 0 NOT NULL,
  "started_at" timestamp,
  "completed_at" timestamp,
  "last_error" text,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);--> statement-breakpoint

DO $$ BEGIN
 ALTER TABLE "campaign_runs" ADD CONSTRAINT "campaign_runs_campaign_id_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."campaigns"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

DO $$ BEGIN
 ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_current_campaign_run_id_campaign_runs_id_fk" FOREIGN KEY ("current_campaign_run_id") REFERENCES "public"."campaign_runs"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "campaign_runs_campaign_idx" ON "campaign_runs" USING btree ("campaign_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "campaign_runs_status_idx" ON "campaign_runs" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "campaign_runs_run_uid_unique" ON "campaign_runs" USING btree ("run_uid");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "campaign_runs_campaign_number_unique" ON "campaign_runs" USING btree ("campaign_id","run_number");--> statement-breakpoint

ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "campaign_run_id" text;--> statement-breakpoint
ALTER TABLE "lead_events" ADD COLUMN IF NOT EXISTS "campaign_run_id" text;--> statement-breakpoint
ALTER TABLE "campaign_scraper_runs" ADD COLUMN IF NOT EXISTS "campaign_run_id" text;--> statement-breakpoint
ALTER TABLE "ai_usage_events" ADD COLUMN IF NOT EXISTS "campaign_run_id" text;--> statement-breakpoint

DO $$ BEGIN
 ALTER TABLE "leads" ADD CONSTRAINT "leads_campaign_run_id_campaign_runs_id_fk" FOREIGN KEY ("campaign_run_id") REFERENCES "public"."campaign_runs"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

DO $$ BEGIN
 ALTER TABLE "lead_events" ADD CONSTRAINT "lead_events_campaign_run_id_campaign_runs_id_fk" FOREIGN KEY ("campaign_run_id") REFERENCES "public"."campaign_runs"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

DO $$ BEGIN
 ALTER TABLE "campaign_scraper_runs" ADD CONSTRAINT "campaign_scraper_runs_campaign_run_id_campaign_runs_id_fk" FOREIGN KEY ("campaign_run_id") REFERENCES "public"."campaign_runs"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "leads_campaign_run_idx" ON "leads" USING btree ("campaign_run_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "lead_events_campaign_run_idx" ON "lead_events" USING btree ("campaign_run_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "campaign_scraper_runs_campaign_run_idx" ON "campaign_scraper_runs" USING btree ("campaign_run_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ai_usage_events_campaign_run_idx" ON "ai_usage_events" USING btree ("campaign_run_id");--> statement-breakpoint

INSERT INTO "campaign_runs" (
  "id",
  "campaign_id",
  "run_number",
  "run_uid",
  "status",
  "config_snapshot",
  "leads_requested",
  "leads_found",
  "valid_emails",
  "emails_sent",
  "emails_failed",
  "replies",
  "started_at",
  "completed_at",
  "last_error",
  "created_at",
  "updated_at"
)
SELECT
  'legacy-' || "id",
  "id",
  1,
  'legacy-' || "id",
  "status",
  jsonb_build_object(
    'name', "name",
    'description', "description",
    'industry', "industry",
    'location', "location",
    'searchKeywords', coalesce("search_keywords", '[]'::jsonb),
    'targetLeadCount', "target_lead_count",
    'scraperConfigId', "scraper_config_id",
    'scraperConfigIds', "scraper_config_ids",
    'leadLimitMode', "lead_limit_mode",
    'emailSubjectTemplate', "email_subject_template",
    'emailBodyTemplate', "email_body_template",
    'senderName', "sender_name"
  ),
  "target_lead_count",
  "scraped_count",
  "email_ready_count" + "emails_sent",
  "emails_sent",
  "emails_failed",
  "replies",
  "created_at",
  CASE WHEN "status" IN ('COMPLETED','FAILED') THEN "updated_at" ELSE NULL END,
  "last_error",
  "created_at",
  "updated_at"
FROM "campaigns"
ON CONFLICT ("campaign_id","run_number") DO NOTHING;--> statement-breakpoint

UPDATE "campaigns"
SET "current_campaign_run_id" = "campaign_runs"."id"
FROM "campaign_runs"
WHERE "campaign_runs"."campaign_id" = "campaigns"."id"
  AND "campaign_runs"."run_number" = 1
  AND "campaigns"."current_campaign_run_id" IS NULL;--> statement-breakpoint

UPDATE "leads"
SET "campaign_run_id" = "campaign_runs"."id"
FROM "campaign_runs"
WHERE "campaign_runs"."campaign_id" = "leads"."campaign_id"
  AND "campaign_runs"."run_number" = 1
  AND "leads"."campaign_run_id" IS NULL;--> statement-breakpoint

UPDATE "lead_events"
SET "campaign_run_id" = "campaign_runs"."id"
FROM "campaign_runs"
WHERE "campaign_runs"."campaign_id" = "lead_events"."campaign_id"
  AND "campaign_runs"."run_number" = 1
  AND "lead_events"."campaign_run_id" IS NULL;--> statement-breakpoint

UPDATE "campaign_scraper_runs"
SET "campaign_run_id" = "campaign_runs"."id"
FROM "campaign_runs"
WHERE "campaign_runs"."campaign_id" = "campaign_scraper_runs"."campaign_id"
  AND "campaign_runs"."run_number" = 1
  AND "campaign_scraper_runs"."campaign_run_id" IS NULL;--> statement-breakpoint

UPDATE "ai_usage_events"
SET "campaign_run_id" = "campaign_runs"."id"
FROM "campaign_runs"
WHERE "campaign_runs"."campaign_id" = "ai_usage_events"."campaign_id"
  AND "campaign_runs"."run_number" = 1
  AND "ai_usage_events"."campaign_run_id" IS NULL;
