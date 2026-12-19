-- Keyword discovery: relevance per job result, crawled site text + full-text index (local search index), job options.
ALTER TABLE "discovery_jobs" ADD COLUMN IF NOT EXISTS "min_relevance" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "discovery_jobs" ADD COLUMN IF NOT EXISTS "expand_links" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "discovery_results" ADD COLUMN IF NOT EXISTS "relevance" integer;
--> statement-breakpoint
ALTER TABLE "discovery_results" ADD COLUMN IF NOT EXISTS "relevance_reasons" jsonb;
--> statement-breakpoint
ALTER TABLE "business_leads" ADD COLUMN IF NOT EXISTS "site_text" text;
--> statement-breakpoint
ALTER TABLE "business_leads" ADD COLUMN IF NOT EXISTS "search_vector" tsvector GENERATED ALWAYS AS (
  setweight(to_tsvector('english', coalesce("company_name", '')), 'A') ||
  setweight(to_tsvector('english', coalesce("category", '') || ' ' || coalesce("industry", '')), 'A') ||
  setweight(to_tsvector('english', coalesce("description", '')), 'B') ||
  setweight(to_tsvector('english', coalesce("site_text", '')), 'C')
) STORED;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "business_leads_search_idx" ON "business_leads" USING gin ("search_vector");
