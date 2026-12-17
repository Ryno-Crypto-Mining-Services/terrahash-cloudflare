/**
 * Log CDP facilitator `/verify` and `/settle` HTTP error responses.
 *
 * `@x402/core` throws `Facilitator verify failed (status):` plus a 200-character
 * excerpt and drops the rest of the body. Workers invocation logs are a
 * separate channel and must not be used to recover that body, because they
 * also store `Payment-Signature` and `X-Payment`.
 *
 * The wrapper records status and a bounded diagnostic body. It matches only
 * the pinned Coinbase facilitator host and the exact verify and settle paths.
 * It does not read the outbound request. Allowlisted error fields are kept;
 * signatures, tokens, payment payloads, and unstructured bodies are omitted.
 * The original response is what `HTTPFacilitatorClient` still receives.
 */

const REDACTED = "redacted";
const MAX_LOG_BODY_CHARS = 2048;
const MAX_DIAGNOSTIC_BYTES = 4096;
const DIAGNOSTIC_READ_MS = 250;
const FACILITATOR_HOST = "api.cdp.coinbase.com";
const VERIFY_PATH = "/platform/v2/x402/verify";
const SETTLE_PATH = "/platform/v2/x402/settle";

const SENSITIVE_KEY =
  /signature|token|secret|authorization|credential|cookie|nonce|api[-_]?key|paymentpayload|paymentrequirements|^payload$/i;

const ALLOWED_KEYS = new Set([
  "errortype",
  "errormessage",
  "errorlink",
  "message",
  "code",
  "type",
  "status",
  "title",
  "detail",
  "error",
  "errors",
]);

const JWT_RE = /eyJ[A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]*){2,4}/g;
const LONG_HEX_RE = /0x[0-9a-fA-F]{64,}/g;
const BEARER_RE = /Bearer\s+[A-Za-z0-9._~+/-]+=*/gi;
const OPAQUE_TOKEN_RE = /[A-Za-z0-9+/_-]{32,}={0,2}/g;

type FacilitatorPhase = "verify" | "settle";

type DiagnosticRead =
  | { kind: "text"; text: string }
  | { kind: "oversized" }
  | { kind: "incomplete" };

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
  let url: URL;
  try {
    url = new URL(requestUrl(input));
  } catch {
    return null;
  }
  if (url.protocol !== "https:") {
    return null;
  }
  if (url.hostname !== FACILITATOR_HOST) {
    return null;
  }
  if (url.username || url.password) {
    return null;
  }
  if (url.port !== "" && url.port !== "443") {
    return null;
  }
  if (url.search !== "" || url.hash !== "") {
    return null;
  }
  const path = url.pathname.replace(/\/+$/, "") || "/";
  if (path === VERIFY_PATH) {
    return "verify";
  }
  if (path === SETTLE_PATH) {
    return "settle";
  }
  return null;
}

function redactString(value: string): string {
  return value
    .replace(JWT_RE, REDACTED)
    .replace(LONG_HEX_RE, REDACTED)
    .replace(BEARER_RE, `Bearer ${REDACTED}`)
    .replace(OPAQUE_TOKEN_RE, REDACTED);
}

function pickAllowed(value: unknown, depth: number): unknown {
  if (depth > 6) {
    return undefined;
  }
  if (typeof value === "string") {
    return redactString(value);
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : undefined;
  }
  if (typeof value === "boolean" || value === null) {
    return value;
  }
  if (Array.isArray(value)) {
    const items: unknown[] = [];
    for (const item of value.slice(0, 8)) {
      const picked = pickAllowed(item, depth + 1);
      if (picked !== undefined) {
        items.push(picked);
      }
    }
    return items;
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      if (SENSITIVE_KEY.test(key) || !ALLOWED_KEYS.has(key.toLowerCase())) {
        continue;
      }
      const picked = pickAllowed(child, depth + 1);
      if (picked !== undefined) {
        out[key] = picked;
      }
    }
    return out;
  }
  return undefined;
}

/** Status plus a redacted body, safe to put on one console line. */
export function formatCdpFacilitatorErrorBody(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return "-";
  }
  let rendered: string;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      return "omitted_unstructured";
    }
    rendered = JSON.stringify(pickAllowed(parsed, 0));
  } catch {
    return "omitted_unstructured";
  }
  if (rendered.length <= MAX_LOG_BODY_CHARS) {
    return rendered;
  }
  return `${rendered.slice(0, MAX_LOG_BODY_CHARS)}…truncated`;
}

function diagnosticBody(read: DiagnosticRead): string {
  switch (read.kind) {
    case "text":
      return formatCdpFacilitatorErrorBody(read.text);
    case "oversized":
      return "omitted_oversized";
    case "incomplete":
      return "omitted_incomplete";
    default: {
      const neverRead: never = read;
      return neverRead;
    }
  }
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

function concatBytes(chunks: Uint8Array[], total: number): Uint8Array {
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

/**
 * Read a diagnostic copy only when the response declares a small body.
 * Missing or oversized lengths are not read, so a stalled facilitator
 * stream cannot delay the caller's failure path.
 */
async function readDiagnosticBody(response: Response): Promise<DiagnosticRead> {
  const header = response.headers.get("content-length");
  if (header === null || !/^\d+$/.test(header)) {
    return { kind: "incomplete" };
  }
  const declared = Number(header);
  if (declared > MAX_DIAGNOSTIC_BYTES) {
    return { kind: "oversized" };
  }
  if (response.body === null) {
    return { kind: "text", text: "" };
  }
  let clone: Response;
  try {
    clone = response.clone();
  } catch {
    return { kind: "incomplete" };
  }
  const reader = clone.body?.getReader();
  if (!reader) {
    return { kind: "text", text: "" };
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  const deadline = Date.now() + DIAGNOSTIC_READ_MS;
  try {
    while (true) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        void reader.cancel().catch(() => undefined);
        return { kind: "incomplete" };
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<"timeout">((resolve) => {
        timer = setTimeout(() => resolve("timeout"), remaining);
      });
      const pending = reader.read();
      pending.catch(() => undefined);
      const next = await Promise.race([pending, timeout]);
      if (timer !== undefined) {
        clearTimeout(timer);
      }
      if (next === "timeout") {
        void reader.cancel().catch(() => undefined);
        return { kind: "incomplete" };
      }
      if (next.done) {
        break;
      }
      total += next.value.byteLength;
      if (total > MAX_DIAGNOSTIC_BYTES) {
        void reader.cancel().catch(() => undefined);
        return { kind: "oversized" };
      }
      chunks.push(next.value);
    }
  } catch {
    void reader.cancel().catch(() => undefined);
    return { kind: "incomplete" };
  }
  const text = new TextDecoder().decode(concatBytes(chunks, total));
  return { kind: "text", text };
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
    const read = await readDiagnosticBody(response);
    const body = diagnosticBody(read);
    console.error(
      `[x402-cdp] event=facilitator_http_error phase=${phase} status=${response.status} body=${body}`,
    );
    return response;
  };
}

let installed = false;
let delegatedInner: FetchLike = (input, init) => {
  throw new Error(
    `facilitator fetch is not installed for ${requestUrl(input)} ${init?.method ?? ""}`,
  );
};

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
  delegatedInner = globalThis.fetch.bind(globalThis);
  globalThis.fetch = cdpFacilitatorLoggingFetch((input, init) =>
    delegatedInner(input, init),
  );
}

/**
 * Test-only. Points the already-installed wrapper at `next` without
 * replacing `globalThis.fetch`, so Workers tests can answer facilitator
 * calls locally and still observe the wrapper.
 */
export function setCdpFacilitatorInnerFetchForTests(next: FetchLike): void {
  delegatedInner = next;
}
