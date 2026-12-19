ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "email_error" text;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "email_error_code" text;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "smtp_response" text;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "email_failed_at" timestamp;--> statement-breakpoint
UPDATE "leads"
SET "email_error" = "last_error",
    "email_failed_at" = COALESCE("email_failed_at", "updated_at")
WHERE "email_status" = 'FAILED' AND "last_error" IS NOT NULL;
