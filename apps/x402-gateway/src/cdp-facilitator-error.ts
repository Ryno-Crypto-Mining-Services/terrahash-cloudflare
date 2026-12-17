/**
 * Log CDP facilitator `/verify` and `/settle` HTTP error responses.
 *
 * `@x402/core` throws `Facilitator verify failed (status):` plus a 200-character
 * excerpt and drops the rest of the body. Workers invocation logs are a
 * separate channel and must not be used to recover that body, because they
 * also store `Payment-Signature` and `X-Payment`.
 *
 * This wrapper records status and the response body only. It does not read
 * the outbound request. Signatures, tokens, and payment payloads are replaced
 * before the line is written. The call still goes through `HTTPFacilitatorClient`.
 */

const REDACTED = "redacted";
const MAX_LOG_BODY_CHARS = 2048;

const SENSITIVE_KEY =
  /signature|token|secret|authorization|credential|cookie|nonce|api[-_]?key|paymentpayload|paymentrequirements|^payload$/i;

const JWT_RE = /eyJ[A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]*){2,4}/g;
const LONG_HEX_RE = /0x[0-9a-fA-F]{64,}/g;
const BEARER_RE = /Bearer\s+[A-Za-z0-9._~+/-]+=*/gi;

type FacilitatorPhase = "verify" | "settle";

type FetchLike = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") {
    return input;
  }
  if (input instanceof URL) {
    return input.href;
  }
  return input.url;
}

export function cdpFacilitatorPhase(
  input: RequestInfo | URL,
): FacilitatorPhase | null {
  let pathname: string;
  try {
    pathname = new URL(requestUrl(input)).pathname.replace(/\/+$/, "");
  } catch {
    return null;
  }
  if (pathname.endsWith("/x402/verify")) {
    return "verify";
  }
  if (pathname.endsWith("/x402/settle")) {
    return "settle";
  }
  return null;
}

function redactString(value: string): string {
  return value
    .replace(JWT_RE, REDACTED)
    .replace(LONG_HEX_RE, REDACTED)
    .replace(BEARER_RE, `Bearer ${REDACTED}`);
}

function redactJson(value: unknown, depth: number): unknown {
  if (depth > 6) {
    return REDACTED;
  }
  if (typeof value === "string") {
    return redactString(value);
  }
  if (
    typeof value === "number" ||
    typeof value === "boolean" ||
    value === null
  ) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactJson(item, depth + 1));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      if (SENSITIVE_KEY.test(key)) {
        out[key] = REDACTED;
      } else {
        out[key] = redactJson(child, depth + 1);
      }
    }
    return out;
  }
  return REDACTED;
}

/** Status plus a redacted body, safe to put on one console line. */
export function formatCdpFacilitatorErrorBody(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return "-";
  }
  let rendered: string;
  try {
    rendered = JSON.stringify(redactJson(JSON.parse(trimmed), 0));
  } catch {
    rendered = redactString(trimmed).replace(/\s+/g, " ");
  }
  if (rendered.length <= MAX_LOG_BODY_CHARS) {
    return rendered;
  }
  return `${rendered.slice(0, MAX_LOG_BODY_CHARS)}…truncated`;
}

export function logCdpFacilitatorHttpError(
  phase: FacilitatorPhase,
  status: number,
  rawBody: string,
): void {
  const body = formatCdpFacilitatorErrorBody(rawBody);
  console.error(
    `[x402-cdp] event=facilitator_http_error phase=${phase} status=${status} body=${body}`,
  );
}

/**
 * Observe facilitator error responses, then return the same Response.
 * `inner` is the fetch already in use. This function does not choose a URL.
 */
export function cdpFacilitatorLoggingFetch(inner: FetchLike): FetchLike {
  return async (input, init) => {
    const response = await inner(input, init);
    const phase = cdpFacilitatorPhase(input);
    if (!phase || response.ok) {
      return response;
    }
    let raw = "";
    try {
      raw = await response.clone().text();
    } catch {
      raw = "";
    }
    logCdpFacilitatorHttpError(phase, response.status, raw);
    return response;
  };
}

let installed = false;

/**
 * Install once per isolate. Later calls are no-ops so a test that replaces
 * `globalThis.fetch` afterwards is left alone, and a second importer does
 * not wrap the wrapper.
 */
export function installCdpFacilitatorErrorLogging(): void {
  if (installed) {
    return;
  }
  installed = true;
  const current = globalThis.fetch.bind(globalThis);
  globalThis.fetch = cdpFacilitatorLoggingFetch(current);
}
