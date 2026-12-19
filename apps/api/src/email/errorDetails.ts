export interface EmailErrorDetails {
  message: string;
  code: string | null;
  smtpResponse: string | null;
  temporary: boolean;
  retryAfterMs: number | null;
}

export function emailErrorDetails(err: unknown): EmailErrorDetails {
  const e = err as Error & {
    code?: string;
    command?: string;
    responseCode?: number;
    response?: string;
    status?: number;
  };

  const code =
    e.code ??
    (e.responseCode ? `SMTP_${e.responseCode}` : undefined) ??
    (e.status ? `HTTP_${e.status}` : undefined) ??
    null;
  const smtpResponse = e.response ?? null;
  const parts = [
    e.message || "unknown email error",
    e.code ? `code=${e.code}` : undefined,
    e.command ? `command=${e.command}` : undefined,
    e.responseCode ? `responseCode=${e.responseCode}` : undefined,
    e.response ? `response=${e.response}` : undefined,
  ].filter(Boolean);
  const message = parts.join("; ");
  const lower = message.toLowerCase();
  const smtpCodeFromText = lower.match(/\b(421|450|451|452|454)[-\s.]/)?.[1] ?? null;
  const transientSocket =
    ["ESOCKET", "ETIMEDOUT", "ECONNECTION", "ECONNRESET", "ECONNREFUSED"].includes(e.code ?? "") ||
    lower.includes("econnrefused") ||
    lower.includes("econnreset") ||
    lower.includes("etimedout") ||
    lower.includes("connection timeout") ||
    lower.includes("socket timeout");
  const temporary =
    e.responseCode === 421 ||
    e.responseCode === 450 ||
    e.responseCode === 451 ||
    e.responseCode === 452 ||
    e.responseCode === 454 ||
    smtpCodeFromText !== null ||
    transientSocket ||
    lower.includes("temporary system problem") ||
    lower.includes("too many login attempts") ||
    lower.includes("try again later") ||
    lower.includes("rate limit") ||
    lower.includes("temporarily");
  const retryAfterMs =
    e.responseCode === 454 || lower.includes("too many login attempts")
      ? 30 * 60 * 1000
      : e.responseCode === 421 || smtpCodeFromText === "421" || lower.includes("temporary system problem")
        ? 30 * 60 * 1000
        : transientSocket
          ? 30 * 60 * 1000
      : temporary
        ? 10 * 60 * 1000
        : null;

  return {
    message,
    code,
    smtpResponse,
    temporary,
    retryAfterMs,
  };
}
