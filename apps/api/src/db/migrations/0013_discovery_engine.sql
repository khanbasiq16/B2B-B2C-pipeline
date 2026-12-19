-- Discovery engine: search-capture campaigns, source attribution, advertising
-- evidence, website crawls and extracted contacts. Additive only: existing
-- campaigns default to discovery_mode 'apify' and keep their behavior.
-- Rollback: drop the five new tables and the two campaigns columns.

ALTER TABLE "campaigns" ADD COLUMN IF NOT EXISTS "discovery_mode" text DEFAULT 'apify' NOT NULL;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN IF NOT EXISTS "require_website" boolean DEFAULT true NOT NULL;--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "discovery_captures" (
	"id" text PRIMARY KEY NOT NULL,
	"campaign_id" text NOT NULL REFERENCES "campaigns"("id") ON DELETE cascade,
	"campaign_run_id" text REFERENCES "campaign_runs"("id") ON DELETE set null,
	"source" text DEFAULT 'google_search_extension' NOT NULL,
	"query" text,
	"page_url" text NOT NULL,
	"content_hash" text NOT NULL,
	"captured_at" timestamp with time zone NOT NULL,
	"organic_count" integer DEFAULT 0 NOT NULL,
	"sponsored_count" integer DEFAULT 0 NOT NULL,
	"leads_created" integer DEFAULT 0 NOT NULL,
	"leads_merged" integer DEFAULT 0 NOT NULL,
	"skipped_count" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'PROCESSED' NOT NULL,
	"warning" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "discovery_captures_campaign_idx" ON "discovery_captures" ("campaign_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "discovery_captures_campaign_hash_unique" ON "discovery_captures" ("campaign_id", "content_hash");--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "business_sources" (
	"id" text PRIMARY KEY NOT NULL,
	"campaign_id" text NOT NULL REFERENCES "campaigns"("id") ON DELETE cascade,
	"capture_id" text NOT NULL REFERENCES "discovery_captures"("id") ON DELETE cascade,
	"lead_id" text REFERENCES "leads"("id") ON DELETE set null,
	"source_type" text NOT NULL,
	"position" integer NOT NULL,
	"title" text,
	"snippet" text,
	"url" text,
	"domain" text,
	"outcome" text NOT NULL,
	"skip_reason" text,
	"observed_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "business_sources_capture_result_unique" ON "business_sources" ("capture_id", "source_type", "position");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "business_sources_lead_idx" ON "business_sources" ("lead_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "business_sources_campaign_idx" ON "business_sources" ("campaign_id");--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "advertising_evidence" (
	"id" text PRIMARY KEY NOT NULL,
	"campaign_id" text NOT NULL REFERENCES "campaigns"("id") ON DELETE cascade,
	"lead_id" text REFERENCES "leads"("id") ON DELETE set null,
	"capture_id" text REFERENCES "discovery_captures"("id") ON DELETE set null,
	"category" text NOT NULL,
	"platform" text NOT NULL,
	"status" text NOT NULL,
	"advertiser_name" text,
	"ad_headline" text,
	"ad_description" text,
	"display_url" text,
	"landing_page_url" text,
	"domain" text,
	"source_query" text,
	"source_url" text,
	"verification_method" text NOT NULL,
	"evidence_html" text,
	"observed_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "advertising_evidence_lead_idx" ON "advertising_evidence" ("lead_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "advertising_evidence_campaign_idx" ON "advertising_evidence" ("campaign_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "advertising_evidence_domain_idx" ON "advertising_evidence" ("domain");--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "website_crawls" (
	"id" text PRIMARY KEY NOT NULL,
	"lead_id" text NOT NULL REFERENCES "leads"("id") ON DELETE cascade,
	"campaign_id" text NOT NULL REFERENCES "campaigns"("id") ON DELETE cascade,
	"domain" text NOT NULL,
	"start_url" text NOT NULL,
	"status" text NOT NULL,
	"pages_crawled" integer DEFAULT 0 NOT NULL,
	"pages" jsonb,
	"extracted" jsonb,
	"error" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "website_crawls_lead_idx" ON "website_crawls" ("lead_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "website_crawls_domain_idx" ON "website_crawls" ("domain");--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "business_contacts" (
	"id" text PRIMARY KEY NOT NULL,
	"lead_id" text NOT NULL REFERENCES "leads"("id") ON DELETE cascade,
	"crawl_id" text REFERENCES "website_crawls"("id") ON DELETE set null,
	"type" text NOT NULL,
	"value" text NOT NULL,
	"normalized" text NOT NULL,
	"source_page" text,
	"extraction_method" text NOT NULL,
	"verification_status" text DEFAULT 'UNVERIFIED' NOT NULL,
	"discovered_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "business_contacts_lead_type_value_unique" ON "business_contacts" ("lead_id", "type", "normalized");
