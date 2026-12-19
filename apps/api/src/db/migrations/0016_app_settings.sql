-- Runtime app settings editable from the dashboard (e.g. the global TEST_MODE
-- switch). A missing key falls back to the environment variable.
-- Rollback: DROP TABLE app_settings.
CREATE TABLE IF NOT EXISTS "app_settings" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
