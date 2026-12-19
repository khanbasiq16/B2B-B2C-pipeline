-- Multi-source Lead Database: campaign-independent business leads, discovery
-- jobs and sources, per-source result history, and the link from campaign
-- leads (the existing campaign↔lead rows) back to the Lead Database.
-- Additive only. Existing contact/crawl tables are reused: their lead_id
-- becomes nullable and a business_lead_id is added.
-- Rollback: drop the new tables and the added columns/indexes (see docs).

CREATE TABLE IF NOT EXISTS "discovery_sources" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"last_success_at" timestamp with time zone,
	"last_error_at" timestamp with time zone,
	"last_error" text,
	"total_records" integer DEFAULT 0 NOT NULL,
	"error_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "discovery_jobs" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"industry" text,
	"category" text,
	"keywords" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"locations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"sources" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"seed_urls" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"require_website" boolean DEFAULT true NOT NULL,
	"target_lead_count" integer NOT NULL,
	"min_lead_score" integer DEFAULT 0 NOT NULL,
	"max_depth" integer NOT NULL,
	"max_pages_per_domain" integer NOT NULL,
	"stats" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"warnings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"error" text,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "discovery_jobs_status_idx" ON "discovery_jobs" ("status");--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "discovery_job_sources" (
	"id" text PRIMARY KEY NOT NULL,
	"job_id" text NOT NULL REFERENCES "discovery_jobs"("id") ON DELETE cascade,
	"source_id" text NOT NULL,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"cursor" jsonb,
	"records_found" integer DEFAULT 0 NOT NULL,
	"error" text,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "discovery_job_sources_job_source_unique" ON "discovery_job_sources" ("job_id", "source_id");--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "business_leads" (
	"id" text PRIMARY KEY NOT NULL,
	"identity_key" text NOT NULL,
	"company_name" text NOT NULL,
	"normalized_name" text NOT NULL,
	"domain" text,
	"website" text,
	"email" text,
	"email_type" text,
	"email_status" text DEFAULT 'UNKNOWN' NOT NULL,
	"email_role_based" boolean DEFAULT false NOT NULL,
	"phone" text,
	"phone_raw" text,
	"phone_country" text,
	"address" text,
	"city" text,
	"state" text,
	"country" text,
	"country_code" text,
	"postal_code" text,
	"industry" text,
	"category" text,
	"description" text,
	"contact_page_url" text,
	"about_page_url" text,
	"social" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"lead_score" integer,
	"score_breakdown" jsonb,
	"quality" text,
	"confidence" integer,
	"status" text DEFAULT 'NEW' NOT NULL,
	"crawl_status" text DEFAULT 'PENDING' NOT NULL,
	"crawl_error" text,
	"duplicate_of_id" text REFERENCES "business_leads"("id") ON DELETE set null,
	"first_discovered_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_verified_at" timestamp with time zone,
	"last_crawled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "business_leads_identity_unique" ON "business_leads" ("identity_key");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "business_leads_domain_idx" ON "business_leads" ("domain");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "business_leads_country_city_idx" ON "business_leads" ("country_code", "city");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "business_leads_score_idx" ON "business_leads" ("lead_score");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "business_leads_email_status_idx" ON "business_leads" ("email_status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "business_leads_created_idx" ON "business_leads" ("created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "business_leads_email_idx" ON "business_leads" ("email");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "business_leads_phone_idx" ON "business_leads" ("phone");--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "discovery_results" (
	"id" text PRIMARY KEY NOT NULL,
	"job_id" text NOT NULL REFERENCES "discovery_jobs"("id") ON DELETE cascade,
	"source_id" text NOT NULL,
	"business_lead_id" text REFERENCES "business_leads"("id") ON DELETE set null,
	"external_id" text NOT NULL,
	"source_url" text,
	"record" jsonb NOT NULL,
	"outcome" text NOT NULL,
	"skip_reason" text,
	"match_score" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "discovery_results_job_source_ext_unique" ON "discovery_results" ("job_id", "source_id", "external_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "discovery_results_lead_idx" ON "discovery_results" ("business_lead_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "discovery_results_job_idx" ON "discovery_results" ("job_id");--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "business_lead_matches" (
	"id" text PRIMARY KEY NOT NULL,
	"business_lead_id" text NOT NULL REFERENCES "business_leads"("id") ON DELETE cascade,
	"matched_business_lead_id" text NOT NULL REFERENCES "business_leads"("id") ON DELETE cascade,
	"score" integer NOT NULL,
	"signals" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"decision" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "business_lead_matches_pair_unique" ON "business_lead_matches" ("business_lead_id", "matched_business_lead_id");--> statement-breakpoint

-- Reuse the contact-evidence and crawl tables for Lead Database records.
ALTER TABLE "business_contacts" ALTER COLUMN "lead_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "business_contacts" ADD COLUMN IF NOT EXISTS "business_lead_id" text REFERENCES "business_leads"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "business_contacts" ADD COLUMN IF NOT EXISTS "contact_type" text;--> statement-breakpoint
ALTER TABLE "business_contacts" ADD COLUMN IF NOT EXISTS "validation" jsonb;--> statement-breakpoint
ALTER TABLE "business_contacts" ADD COLUMN IF NOT EXISTS "last_seen_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "business_contacts_blead_type_value_unique" ON "business_contacts" ("business_lead_id", "type", "normalized");--> statement-breakpoint

ALTER TABLE "website_crawls" ALTER COLUMN "lead_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "website_crawls" ALTER COLUMN "campaign_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "website_crawls" ADD COLUMN IF NOT EXISTS "business_lead_id" text REFERENCES "business_leads"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "website_crawls" ADD COLUMN IF NOT EXISTS "discovery_job_id" text REFERENCES "discovery_jobs"("id") ON DELETE set null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "website_crawls_business_lead_idx" ON "website_crawls" ("business_lead_id");--> statement-breakpoint

-- Campaign assignment: a campaign lead row may come from the Lead Database.
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "business_lead_id" text REFERENCES "business_leads"("id") ON DELETE set null;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "leads_campaign_business_lead_unique" ON "leads" ("campaign_id", "business_lead_id");
