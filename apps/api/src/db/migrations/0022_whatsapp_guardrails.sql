-- WhatsApp sending guardrails: an account's sending can be paused automatically (circuit breaker) with a reason.
ALTER TABLE "whatsapp_accounts" ADD COLUMN IF NOT EXISTS "sending_paused_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "whatsapp_accounts" ADD COLUMN IF NOT EXISTS "sending_paused_reason" text;
