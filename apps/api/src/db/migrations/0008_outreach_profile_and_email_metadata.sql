CREATE TABLE IF NOT EXISTS "outreach_profiles" (
  "id" text PRIMARY KEY NOT NULL,
  "full_name" text NOT NULL,
  "job_title" text,
  "company_name" text,
  "sender_email" text,
  "reply_to_email" text,
  "phone" text,
  "portfolio_url" text,
  "company_website_url" text,
  "github_url" text,
  "linkedin_url" text,
  "behance_url" text,
  "dribbble_url" text,
  "booking_url" text,
  "location" text,
  "bio" text,
  "default_cta" text,
  "signature" text,
  "physical_address" text,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);--> statement-breakpoint

ALTER TABLE "campaigns" ADD COLUMN IF NOT EXISTS "outreach_strategy" text DEFAULT 'website_redesign' NOT NULL;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN IF NOT EXISTS "custom_pitch" text;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN IF NOT EXISTS "email_detail_level" text DEFAULT 'detailed' NOT NULL;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN IF NOT EXISTS "email_tone" text DEFAULT 'consultative' NOT NULL;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN IF NOT EXISTS "custom_tone" text;--> statement-breakpoint

ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "website_analysis" jsonb;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "email_plain_text_body" text;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "email_html_body" text;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "pitch_type" text;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "primary_opportunity" text;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "secondary_opportunity" text;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "email_variant" text;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "ai_model" text;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "email_generated_at" timestamp;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "generation_metadata" jsonb;--> statement-breakpoint

UPDATE "leads"
SET "email_plain_text_body" = "email_body"
WHERE "email_plain_text_body" IS NULL AND "email_body" IS NOT NULL;
