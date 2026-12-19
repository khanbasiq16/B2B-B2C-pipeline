import pino from "pino";

/**
 * Secrets are redacted even if an object containing them is logged by
 * mistake (request headers, provider configs, token rows).
 */
export const REDACT_PATHS = [
  "authorization",
  "*.authorization",
  "headers.authorization",
  "*.headers.authorization",
  "headers.cookie",
  "*.headers.cookie",
  "token",
  "*.token",
  "tokenHash",
  "*.tokenHash",
  "apiKey",
  "*.apiKey",
  "api_key",
  "*.api_key",
  "password",
  "*.password",
  "passwordHash",
  "*.passwordHash",
  "SMTP_PASS",
  "['x-api-key']",
  "*['x-api-key']",
];

export const logger = pino({
  level: process.env.LOG_LEVEL ?? "info",
  redact: { paths: REDACT_PATHS, censor: "[REDACTED]" },
  transport:
    process.env.NODE_ENV === "production"
      ? undefined
      : { target: "pino-pretty", options: { colorize: true } },
});
