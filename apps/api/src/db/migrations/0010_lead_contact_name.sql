ALTER TABLE "leads" ADD COLUMN "contact_name" text;--> statement-breakpoint
ALTER TYPE "public"."lead_failure_stage" ADD VALUE 'EMAIL_VALIDATION_FAILED' BEFORE 'SMTP_SEND_FAILED';
