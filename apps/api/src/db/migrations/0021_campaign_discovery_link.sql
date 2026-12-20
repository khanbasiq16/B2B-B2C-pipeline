-- A Lead Database campaign can start its own discovery job; the job remembers which campaign run it feeds.
ALTER TABLE "discovery_jobs" ADD COLUMN IF NOT EXISTS "campaign_id" text REFERENCES "campaigns"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "discovery_jobs" ADD COLUMN IF NOT EXISTS "campaign_run_id" text;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "discovery_jobs_campaign_idx" ON "discovery_jobs" ("campaign_id");
