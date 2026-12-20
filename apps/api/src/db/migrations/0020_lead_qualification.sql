-- Industry-aware lead qualification: separate scores and a status per job result,
-- rule-based classification on the lead, and email category/evidence on contacts.
ALTER TABLE "discovery_results" ADD COLUMN IF NOT EXISTS "lead_status" text;--> statement-breakpoint
ALTER TABLE "discovery_results" ADD COLUMN IF NOT EXISTS "business_category" text;--> statement-breakpoint
ALTER TABLE "discovery_results" ADD COLUMN IF NOT EXISTS "business_label" text;--> statement-breakpoint
ALTER TABLE "discovery_results" ADD COLUMN IF NOT EXISTS "industry" text;--> statement-breakpoint
ALTER TABLE "discovery_results" ADD COLUMN IF NOT EXISTS "business_type_confidence" integer;--> statement-breakpoint
ALTER TABLE "discovery_results" ADD COLUMN IF NOT EXISTS "country_status" text;--> statement-breakpoint
ALTER TABLE "discovery_results" ADD COLUMN IF NOT EXISTS "country_confidence" integer;--> statement-breakpoint
ALTER TABLE "discovery_results" ADD COLUMN IF NOT EXISTS "contact_quality" integer;--> statement-breakpoint
ALTER TABLE "discovery_results" ADD COLUMN IF NOT EXISTS "source_reliability" integer;--> statement-breakpoint
ALTER TABLE "discovery_results" ADD COLUMN IF NOT EXISTS "qualification" jsonb;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "discovery_results_job_status_idx" ON "discovery_results" ("job_id", "lead_status");--> statement-breakpoint
ALTER TABLE "business_leads" ADD COLUMN IF NOT EXISTS "classification" jsonb;--> statement-breakpoint
ALTER TABLE "business_contacts" ADD COLUMN IF NOT EXISTS "email_category" text;--> statement-breakpoint
ALTER TABLE "business_contacts" ADD COLUMN IF NOT EXISTS "evidence" jsonb;
