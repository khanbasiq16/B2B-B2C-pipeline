import { AIProviderError, type AIErrorCode, type AIProviderName } from "./types";

/**
 * Maps each vendor SDK's error onto one normalized AIErrorCode, so the
 * dashboard can say "Insufficient API credits" no matter who returned it.
 *
 * Matching is deliberately status-first, message-second: HTTP status is stable,
 * while provider wording changes. The verbatim provider message is always
 * preserved on the resulting AIProviderError.
 */

/**
 * Anthropic identity-linked keys are scoped to a workspace. Two distinct
 * failures come back as generic 400/404 and must not be read as "bad model":
 *   400 "anthropic-workspace-id is required ..."  -> configuration missing
 *   404 "Workspace `<id>` not found."             -> configured workspace wrong
 */
const WORKSPACE_MISSING_PATTERNS = [
  /workspace[-_\s]?id is required/i,
  /identity-linked api key/i,
];

const WORKSPACE_INVALID_PATTERNS = [
  /workspace `[^`]*` not found/i,
  /workspace not found/i,
  /invalid workspace/i,
];

/** Spend caps are distinct from an empty balance — different user fix. */
const SPEND_LIMIT_PATTERNS = [
  /spend limit/i,
  /budget.*exceeded/i,
  /usage limit reached/i,
];

/** Credit/quota wording each provider uses inside an otherwise-generic 400/429. */
const CREDIT_PATTERNS = [
  /credit balance is too low/i, // Anthropic
  /no credits remaining/i, // OpenAI
  /credit_balance_exhausted/i, // OpenAI
  /insufficient[_\s]?quota/i, // OpenAI
  /exceeded your current quota/i, // OpenAI
  /billing/i,
  /payment required/i,
  /out of credits?/i,
  /free tier/i,
];

const MODEL_PATTERNS = [
  /model[^.]*not found/i,
  /does not exist/i,
  /unknown model/i,
  /not supported for/i,
  /invalid model/i,
];

const AUTH_PATTERNS = [
  /invalid[_\s]?api[_\s]?key/i,
  /incorrect api key/i,
  /unauthorized/i,
  /authentication/i,
  /api key not valid/i, // Google
  /permission denied/i,
];

const TIMEOUT_PATTERNS = [/timed? ?out/i, /etimedout/i, /aborted/i];

const NETWORK_PATTERNS = [/econnreset/i, /econnrefused/i, /enotfound/i, /eai_again/i, /fetch failed/i, /socket hang up/i];

function messageOf(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === "string") return err;
  try {
    return JSON.stringify(err);
  } catch {
    return "unknown error";
  }
}

function statusOf(err: unknown): number | undefined {
  const e = err as { status?: number; statusCode?: number; code?: unknown };
  if (typeof e?.status === "number") return e.status;
  if (typeof e?.statusCode === "number") return e.statusCode;
  return undefined;
}

export function classifyProviderError(
  status: number | undefined,
  message: string
): AIErrorCode {
  // Wording is checked before status because the interesting failures all
  // arrive as generic 400/404/429. Order matters: a "workspace not found" 404
  // is a configuration problem, NOT a missing model, and a 429 carrying
  // "no credits remaining" is billing, NOT rate limiting.
  if (WORKSPACE_INVALID_PATTERNS.some((re) => re.test(message))) {
    return "AI_PROVIDER_WORKSPACE_ERROR";
  }
  if (WORKSPACE_MISSING_PATTERNS.some((re) => re.test(message))) {
    return "AI_PROVIDER_CONFIG_REQUIRED";
  }
  if (SPEND_LIMIT_PATTERNS.some((re) => re.test(message))) return "AI_PROVIDER_SPEND_LIMIT";
  if (CREDIT_PATTERNS.some((re) => re.test(message))) return "AI_PROVIDER_CREDIT_ERROR";
  if (MODEL_PATTERNS.some((re) => re.test(message))) return "AI_MODEL_NOT_FOUND";
  if (TIMEOUT_PATTERNS.some((re) => re.test(message))) return "AI_PROVIDER_TIMEOUT";
  if (NETWORK_PATTERNS.some((re) => re.test(message))) return "AI_PROVIDER_NETWORK_ERROR";

  if (status === 401) return "AI_PROVIDER_AUTH_ERROR";
  if (status === 403) return "AI_PROVIDER_PERMISSION_DENIED";
  if (status === 404) return "AI_MODEL_NOT_FOUND";
  if (status === 429) return "AI_PROVIDER_RATE_LIMIT";
  if (status === 408 || status === 504) return "AI_PROVIDER_TIMEOUT";
  if (status !== undefined && status >= 500) return "AI_PROVIDER_UNAVAILABLE";

  if (AUTH_PATTERNS.some((re) => re.test(message))) return "AI_PROVIDER_AUTH_ERROR";
  if (/rate limit/i.test(message)) return "AI_PROVIDER_RATE_LIMIT";
  if (status === 400) return "AI_PROVIDER_BAD_REQUEST";

  return "AI_PROVIDER_UNAVAILABLE";
}

export function normalizeProviderError(
  err: unknown,
  provider: AIProviderName,
  model: string
): AIProviderError {
  if (err instanceof AIProviderError) return err;

  const message = messageOf(err);
  const status = statusOf(err);

  return new AIProviderError({
    code: classifyProviderError(status, message),
    provider,
    model,
    providerMessage: message,
    status,
  });
}
