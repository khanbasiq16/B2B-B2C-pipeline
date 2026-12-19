-- Multi-channel outreach: AI outreach profiles, message review, WhatsApp accounts (Baileys / Cloud API),
-- encrypted WhatsApp auth state, delivery events, consent records. Extends existing tables; no new lead/campaign tables.
ALTER TABLE "business_leads" ADD COLUMN IF NOT EXISTS "whatsapp" text;
--> statement-breakpoint
ALTER TABLE "business_leads" ADD COLUMN IF NOT EXISTS "whatsapp_source" text;
--> statement-breakpoint
ALTER TABLE "business_leads" ADD COLUMN IF NOT EXISTS "ai_classification" jsonb;
--> statement-breakpoint
ALTER TABLE "discovery_jobs" ADD COLUMN IF NOT EXISTS "options" jsonb DEFAULT '{}'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "whatsapp" text;
--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "email_review" text;
--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "email_reviewed_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "email_reviewed_by" text;
--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN IF NOT EXISTS "channel" text DEFAULT 'EMAIL' NOT NULL;
--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN IF NOT EXISTS "require_approval" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN IF NOT EXISTS "whatsapp_account_id" text;
--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN IF NOT EXISTS "outreach_profile_id" text;
--> statement-breakpoint
ALTER TABLE "outreach_profiles" ADD COLUMN IF NOT EXISTS "label" text;
--> statement-breakpoint
ALTER TABLE "outreach_profiles" ADD COLUMN IF NOT EXISTS "what_we_do" text;
--> statement-breakpoint
ALTER TABLE "outreach_profiles" ADD COLUMN IF NOT EXISTS "services_offered" text;
--> statement-breakpoint
ALTER TABLE "outreach_profiles" ADD COLUMN IF NOT EXISTS "ideal_customer" text;
--> statement-breakpoint
ALTER TABLE "outreach_profiles" ADD COLUMN IF NOT EXISTS "target_industries" jsonb DEFAULT '[]'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE "outreach_profiles" ADD COLUMN IF NOT EXISTS "value_proposition" text;
--> statement-breakpoint
ALTER TABLE "outreach_profiles" ADD COLUMN IF NOT EXISTS "preferred_tone" text DEFAULT 'professional' NOT NULL;
--> statement-breakpoint
ALTER TABLE "outreach_profiles" ADD COLUMN IF NOT EXISTS "message_length" text DEFAULT 'short' NOT NULL;
--> statement-breakpoint
ALTER TABLE "outreach_profiles" ADD COLUMN IF NOT EXISTS "whatsapp_intro" text;
--> statement-breakpoint
ALTER TABLE "outreach_profiles" ADD COLUMN IF NOT EXISTS "is_default" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "whatsapp_accounts" (
  "id" text PRIMARY KEY NOT NULL,
  "label" text NOT NULL,
  "provider" text NOT NULL,
  "phone_number" text,
  "status" text DEFAULT 'DISCONNECTED' NOT NULL,
  "desired_state" text DEFAULT 'DISCONNECTED' NOT NULL,
  "cloud_config_enc" text,
  "last_connected_at" timestamp with time zone,
  "last_disconnected_at" timestamp with time zone,
  "last_error" text,
  "created_by" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "whatsapp_auth_state" (
  "account_id" text NOT NULL REFERENCES "whatsapp_accounts"("id") ON DELETE cascade,
  "type" text NOT NULL,
  "key_id" text NOT NULL,
  "value_enc" text NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  PRIMARY KEY ("account_id", "type", "key_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "outreach_messages" (
  "id" text PRIMARY KEY NOT NULL,
  "campaign_id" text NOT NULL REFERENCES "campaigns"("id") ON DELETE cascade,
  "lead_id" text NOT NULL REFERENCES "leads"("id") ON DELETE cascade,
  "channel" text NOT NULL,
  "recipient" text,
  "subject" text,
  "body" text NOT NULL,
  "status" text DEFAULT 'GENERATED' NOT NULL,
  "whatsapp_account_id" text REFERENCES "whatsapp_accounts"("id") ON DELETE set null,
  "provider_message_id" text,
  "test_send" boolean DEFAULT false NOT NULL,
  "generated_by" text,
  "edited" boolean DEFAULT false NOT NULL,
  "reviewed_by" text,
  "reviewed_at" timestamp with time zone,
  "reject_reason" text,
  "queued_at" timestamp with time zone,
  "sent_at" timestamp with time zone,
  "delivered_at" timestamp with time zone,
  "read_at" timestamp with time zone,
  "failed_at" timestamp with time zone,
  "error" text,
  "attempts" integer DEFAULT 0 NOT NULL,
  "metadata" jsonb,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "outreach_messages_campaign_lead_channel_unique" ON "outreach_messages" ("campaign_id", "lead_id", "channel");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "outreach_messages_status_idx" ON "outreach_messages" ("campaign_id", "channel", "status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "outreach_messages_provider_id_idx" ON "outreach_messages" ("provider_message_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "message_delivery_events" (
  "id" bigserial PRIMARY KEY NOT NULL,
  "message_id" text NOT NULL REFERENCES "outreach_messages"("id") ON DELETE cascade,
  "status" text NOT NULL,
  "detail" jsonb,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "message_delivery_events_message_idx" ON "message_delivery_events" ("message_id", "id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "contact_consent_records" (
  "id" text PRIMARY KEY NOT NULL,
  "channel" text NOT NULL,
  "address" text NOT NULL,
  "status" text NOT NULL,
  "source" text NOT NULL,
  "evidence" text,
  "recorded_by" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "contact_consent_lookup_idx" ON "contact_consent_records" ("channel", "address", "created_at");
