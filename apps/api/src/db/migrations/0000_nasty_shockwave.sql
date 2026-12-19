CREATE TYPE "public"."campaign_status" AS ENUM('DRAFT', 'SCRAPING', 'ENRICHING', 'QUALIFYING', 'GENERATING_EMAILS', 'SENDING', 'PAUSED', 'COMPLETED', 'FAILED');--> statement-breakpoint
CREATE TYPE "public"."email_event_type" AS ENUM('SENT', 'TEST_SEND', 'OPENED', 'CLICKED', 'BOUNCED', 'COMPLAINED', 'REPLIED', 'UNSUBSCRIBED', 'FAILED');--> statement-breakpoint
CREATE TYPE "public"."email_status" AS ENUM('NOT_READY', 'READY', 'QUEUED', 'SENDING', 'SENT', 'FAILED', 'REPLIED', 'UNSUBSCRIBED');--> statement-breakpoint
CREATE TYPE "public"."qualification_status" AS ENUM('PENDING', 'ANALYZING', 'QUALIFIED', 'DISQUALIFIED', 'FAILED');--> statement-breakpoint
CREATE TYPE "public"."scrape_status" AS ENUM('PENDING', 'SCRAPED', 'FAILED');--> statement-breakpoint
CREATE TABLE "campaigns" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"industry" text NOT NULL,
	"location" text NOT NULL,
	"target_lead_count" integer NOT NULL,
	"scraped_count" integer DEFAULT 0 NOT NULL,
	"qualified_count" integer DEFAULT 0 NOT NULL,
	"email_ready_count" integer DEFAULT 0 NOT NULL,
	"emails_sent" integer DEFAULT 0 NOT NULL,
	"emails_failed" integer DEFAULT 0 NOT NULL,
	"replies" integer DEFAULT 0 NOT NULL,
	"unsubscribed" integer DEFAULT 0 NOT NULL,
	"status" "campaign_status" DEFAULT 'DRAFT' NOT NULL,
	"test_mode" boolean DEFAULT true NOT NULL,
	"apify_run_id" text,
	"apify_dataset_id" text,
	"apify_status" text,
	"scrape_ingest_cursor" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "email_events" (
	"id" text PRIMARY KEY NOT NULL,
	"lead_id" text NOT NULL,
	"type" "email_event_type" NOT NULL,
	"provider_message_id" text,
	"payload" jsonb,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "leads" (
	"id" text PRIMARY KEY NOT NULL,
	"campaign_id" text NOT NULL,
	"company_name" text NOT NULL,
	"category" text,
	"website" text,
	"domain" text,
	"email" text,
	"phone" text,
	"address" text,
	"city" text,
	"state" text,
	"country" text,
	"google_maps_url" text,
	"rating" double precision,
	"review_count" integer,
	"linkedin" text,
	"facebook" text,
	"instagram" text,
	"contact_page_url" text,
	"source" text DEFAULT 'apify' NOT NULL,
	"scrape_status" "scrape_status" DEFAULT 'PENDING' NOT NULL,
	"qualification_status" "qualification_status" DEFAULT 'PENDING' NOT NULL,
	"website_opportunity_score" integer,
	"website_issues" jsonb,
	"email_status" "email_status" DEFAULT 'NOT_READY' NOT NULL,
	"email_subject" text,
	"email_body" text,
	"email_sent_at" timestamp,
	"email_opened_at" timestamp,
	"email_clicked_at" timestamp,
	"email_replied_at" timestamp,
	"is_test_send" boolean DEFAULT false NOT NULL,
	"unsubscribe_status" boolean DEFAULT false NOT NULL,
	"blocked" boolean DEFAULT false NOT NULL,
	"retry_count" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "suppression_entries" (
	"id" text PRIMARY KEY NOT NULL,
	"email" text,
	"domain" text,
	"reason" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "email_events" ADD CONSTRAINT "email_events_lead_id_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."leads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leads" ADD CONSTRAINT "leads_campaign_id_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."campaigns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "campaigns_status_idx" ON "campaigns" USING btree ("status");--> statement-breakpoint
CREATE INDEX "email_events_lead_idx" ON "email_events" USING btree ("lead_id");--> statement-breakpoint
CREATE INDEX "email_events_type_idx" ON "email_events" USING btree ("type");--> statement-breakpoint
CREATE UNIQUE INDEX "leads_campaign_domain_unique" ON "leads" USING btree ("campaign_id","domain");--> statement-breakpoint
CREATE INDEX "leads_campaign_idx" ON "leads" USING btree ("campaign_id");--> statement-breakpoint
CREATE INDEX "leads_email_idx" ON "leads" USING btree ("email");--> statement-breakpoint
CREATE INDEX "leads_domain_idx" ON "leads" USING btree ("domain");--> statement-breakpoint
CREATE INDEX "leads_qualification_idx" ON "leads" USING btree ("qualification_status");--> statement-breakpoint
CREATE INDEX "leads_email_status_idx" ON "leads" USING btree ("email_status");--> statement-breakpoint
CREATE INDEX "leads_score_idx" ON "leads" USING btree ("website_opportunity_score");--> statement-breakpoint
CREATE INDEX "suppression_email_idx" ON "suppression_entries" USING btree ("email");--> statement-breakpoint
CREATE INDEX "suppression_domain_idx" ON "suppression_entries" USING btree ("domain");