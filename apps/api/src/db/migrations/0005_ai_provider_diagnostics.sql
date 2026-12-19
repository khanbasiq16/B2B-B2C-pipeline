-- Richer provider health statuses, provider-scoped settings, and removal of a
-- workspace ID that leaked in from the legacy ANTHROPIC_* environment variables.

ALTER TYPE "ai_provider_status" ADD VALUE IF NOT EXISTS 'WORKSPACE_ERROR';--> statement-breakpoint
ALTER TYPE "ai_provider_status" ADD VALUE IF NOT EXISTS 'CONFIG_REQUIRED';--> statement-breakpoint
ALTER TYPE "ai_provider_status" ADD VALUE IF NOT EXISTS 'PERMISSION_ERROR';--> statement-breakpoint

-- Diagnostics from the most recent connection test (auth / model / billing /
-- configuration). Non-sensitive; no provider payloads are stored here.
ALTER TABLE "ai_provider_configs" ADD COLUMN IF NOT EXISTS "last_diagnostics" jsonb;--> statement-breakpoint
ALTER TABLE "ai_provider_configs" ADD COLUMN IF NOT EXISTS "last_error_code" text;--> statement-breakpoint

-- Provider settings must never be shared between providers. Strip any key that
-- does not belong to the provider on that row.
UPDATE "ai_provider_configs"
SET "extra_config" = "extra_config" - 'workspaceId'
WHERE "provider" <> 'ANTHROPIC' AND "extra_config" ? 'workspaceId';--> statement-breakpoint

UPDATE "ai_provider_configs"
SET "extra_config" = "extra_config" - 'organizationId' - 'projectId'
WHERE "provider" <> 'OPENAI'
  AND ("extra_config" ? 'organizationId' OR "extra_config" ? 'projectId');--> statement-breakpoint

/*
 * The Anthropic workspace ID was seeded from ANTHROPIC_WORKSPACE_ID in .env and
 * does not belong to the API key now stored on this row: Anthropic resolves it
 * and answers 404 "Workspace `...` not found", which broke every request.
 *
 * It is cleared rather than corrected because only the account owner knows the
 * right value. With no workspace header, an identity-linked key returns a clear
 * "workspace id is required" (AI_PROVIDER_CONFIG_REQUIRED) prompting the admin
 * to enter the correct one, and a classic key simply starts working.
 *
 * Nothing else on the row is touched — the API key and model are preserved.
 */
UPDATE "ai_provider_configs"
SET "extra_config" = NULLIF("extra_config" - 'workspaceId', '{}'::jsonb),
    "status" = 'NOT_TESTED',
    "last_error" = NULL,
    "updated_at" = now()
WHERE "provider" = 'ANTHROPIC' AND "extra_config" ? 'workspaceId';
