-- Extension tokens (scoped, hashed), LIVE-mode audit columns, identity
-- matches between leads, retention bookkeeping and local-pack details.
-- Additive only. Rollback: drop the three new tables and the added columns.

CREATE TABLE IF NOT EXISTS "extension_tokens" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"token_hash" text NOT NULL,
	"token_prefix" text NOT NULL,
	"scopes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"replaced_by_id" text
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "extension_tokens_hash_unique" ON "extension_tokens" ("token_hash");--> statement-breakpoint

ALTER TABLE "campaigns" ADD COLUMN IF NOT EXISTS "live_enabled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN IF NOT EXISTS "live_enabled_by" text;--> statement-breakpoint

ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "duplicate_of_lead_id" text REFERENCES "leads"("id") ON DELETE set null;--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "lead_identity_matches" (
	"id" text PRIMARY KEY NOT NULL,
	"campaign_id" text NOT NULL REFERENCES "campaigns"("id") ON DELETE cascade,
	"lead_id" text NOT NULL REFERENCES "leads"("id") ON DELETE cascade,
	"matched_lead_id" text NOT NULL REFERENCES "leads"("id") ON DELETE cascade,
	"score" integer NOT NULL,
	"signals" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"decision" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "lead_identity_matches_pair_unique" ON "lead_identity_matches" ("lead_id", "matched_lead_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "lead_identity_matches_campaign_idx" ON "lead_identity_matches" ("campaign_id");--> statement-breakpoint

ALTER TABLE "advertising_evidence" ADD COLUMN IF NOT EXISTS "evidence_purged_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "website_crawls" ADD COLUMN IF NOT EXISTS "pages_purged_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "business_sources" ADD COLUMN IF NOT EXISTS "details" jsonb;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "advertising_evidence_observed_idx" ON "advertising_evidence" ("observed_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "website_crawls_started_idx" ON "website_crawls" ("started_at");--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "retention_runs" (
	"id" text PRIMARY KEY NOT NULL,
	"dry_run" boolean NOT NULL,
	"trigger" text NOT NULL,
	"settings" jsonb NOT NULL,
	"summary" jsonb,
	"error" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
