-- Strict sequential per-lead pipeline tracking:
--   1. SCRAPING (scrape_status)
--   2. QUALIFICATION (qualification_status)
--   3. EMAIL_DISCOVERY (email_discovery_status)
--   4. EMAIL_GENERATION (email_generation_status)
--   5. EMAIL_DELIVERY (email_status)
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "email_discovery_status" text NOT NULL DEFAULT 'PENDING';--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "email_discovery_completed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "email_discovery_error" text;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "email_generation_status" text NOT NULL DEFAULT 'PENDING';--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "email_generation_error" text;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "pipeline_current_stage" text;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "leads_email_discovery_status_idx" ON "leads" ("email_discovery_status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "leads_email_generation_status_idx" ON "leads" ("email_generation_status");--> statement-breakpoint
UPDATE "leads"
SET "email_discovery_status" = 'COMPLETED',
    "email_discovery_completed_at" = COALESCE("email_generated_at", "updated_at"),
    "email_generation_status" = 'COMPLETED'
WHERE "email_discovery_status" = 'PENDING'
  AND ("email_generated_at" IS NOT NULL OR "email_subject" IS NOT NULL OR "email_body" IS NOT NULL);--> statement-breakpoint
UPDATE "leads"
SET "email_discovery_status" = 'COMPLETED',
    "email_discovery_completed_at" = "updated_at"
WHERE "email_discovery_status" = 'PENDING'
  AND "qualification_status" = 'QUALIFIED'
  AND "email" IS NOT NULL;--> statement-breakpoint
UPDATE "leads"
SET "email_discovery_status" = 'FAILED',
    "email_discovery_error" = COALESCE("last_error", 'No public email found')
WHERE "email_discovery_status" = 'PENDING'
  AND "qualification_status" = 'DISQUALIFIED'
  AND "email" IS NULL;--> statement-breakpoint
UPDATE "leads"
SET "email_generation_status" = 'FAILED',
    "email_generation_error" = "last_error"
WHERE "email_generation_status" = 'PENDING'
  AND "email_status" = 'FAILED'
  AND "failure_stage" IN ('AI_EMAIL_GENERATION_FAILED', 'EMAIL_VALIDATION_FAILED');
