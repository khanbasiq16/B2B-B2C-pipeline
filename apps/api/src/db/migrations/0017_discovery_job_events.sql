-- Live log of a discovery job (sources, searches, leads, crawls, retries, errors).
-- Rollback: DROP TABLE discovery_job_events.
CREATE TABLE IF NOT EXISTS "discovery_job_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"job_id" text NOT NULL REFERENCES "discovery_jobs"("id") ON DELETE cascade,
	"level" text DEFAULT 'info' NOT NULL,
	"type" text NOT NULL,
	"message" text NOT NULL,
	"payload" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "discovery_job_events_job_id_idx" ON "discovery_job_events" ("job_id", "id");
