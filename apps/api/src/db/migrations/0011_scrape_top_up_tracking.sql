ALTER TABLE "campaigns" ADD COLUMN IF NOT EXISTS "scrape_top_up_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN IF NOT EXISTS "last_scrape_unique_count" integer DEFAULT 0 NOT NULL;
