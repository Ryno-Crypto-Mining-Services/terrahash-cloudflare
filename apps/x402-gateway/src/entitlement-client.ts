/**
 * Default-off Autopilot entitlement reporter (TA-218 / TA-229).
 *
 * Posts Worker settle-evidence wire JSON to Autopilot intake. Uses an injected
 * transport so this module never invokes the global network API (x402
 * outbound-fetch forbid). Live HTTP transport is constructed by callers that
 * inject a fetchImpl once Autopilot intake URL + auth are approved.
 *
 * AppSec (TA-229 Lead 1): intake URL must be https except loopback for tests.
 * AppSec (TA-255 / PR #47 Lead 1): https intake hostname must be pinned
 * (`origin.api.rynocrypto.com`) so Access service-token + HMAC settle evidence
 * cannot be posted to an arbitrary https host via a tampered intake URL.
 * AppSec (PR #44 Lead 4 / Autopilot #60): HMAC + timestamp only — never send
 * the shared secret in plaintext. Shared secret is required for HTTP transport.
 * Fetch uses `redirect: "manual"` so auth headers are never followed off-origin
 * (Workers reject `redirect: "error"` with TypeError — CF Request API).
 *
 * Default: disabled → fail closed (no report). Product settle registration
 * remains separately gated (TA-221). Live report enable needs Elvis yes.
 * Wired via entitlement-report afterSettle when the report flag is on.
 */

import {
  assertValidSettleEvidenceWire,
  type WorkerSettleEvidenceWire,
} from "./settle-evidence";

export type EntitlementOutcomeKind =
  | "granted"
  | "replayed"
  | "reconcile"
  | "rejected"
  | "disabled"
  | "transport_error";

const ENTITLEMENT_OUTCOME_KINDS: ReadonlySet<string> = new Set([
  "granted",
  "replayed",
  "reconcile",
  "rejected",
  "disabled",
  "transport_error",
]);

export type EntitlementReportResult = {
  kind: EntitlementOutcomeKind;
  payment_id?: string | null;
  entitlement_id?: string | null;
  reconcile_ticket_id?: string | null;
  reused?: boolean;
  message?: string;
};

export type EntitlementTransport = {
  postSettleEvidence: (
    body: WorkerSettleEvidenceWire,
    options?: {
      signal?: AbortSignal;
      deliverable?: Record<string, unknown> | null;
    },
  ) => Promise<EntitlementReportResult>;
};

export type EntitlementClientConfig = {
  enabled: boolean;
  transport: EntitlementTransport;
  /**
   * Optional deliverable envelope to include for Autopilot commit.
   * Autopilot sibling decides how to bind this on intake.
   */
  deliverable?: Record<string, unknown> | null;
};

export type EntitlementReportRequest = {
  evidence: WorkerSettleEvidenceWire;
  deliverable?: Record<string, unknown> | null;
  signal?: AbortSignal;
};

/**
 * No-op transport used when the client is disabled or unconfigured.
 */
export function createDisabledEntitlementTransport(): EntitlementTransport {
  return {
    async postSettleEvidence() {
      return {
        kind: "disabled",
        message: "Autopilot entitlement reporter is disabled (fail closed)",
      };
    },
  };
}

function isLoopbackHostname(hostname: string): boolean {
  const host = hostname.trim().toLowerCase();
  return (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "[::1]" ||
    host === "::1"
  );
}

/**
 * Production Autopilot Tunnel intake host (E7). Only this https hostname may
 * receive Worker entitlement posts (Access token + HMAC settle evidence).
 */
export const ALLOWED_ENTITLEMENT_INTAKE_HOSTNAMES: ReadonlySet<string> =
  new Set(["origin.api.rynocrypto.com"]);

/**
 * TA-229 Lead 1: require https except loopback (unit/dev only).
 * TA-255 / PR #47 Lead 1: pin https hostname to Autopilot origin intake.
 */
export function assertAllowedEntitlementIntakeUrl(intakeUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(intakeUrl);
  } catch {
    throw new Error("entitlement intakeUrl must be an absolute URL");
  }
  if (parsed.protocol === "https:") {
    // ok — hostname pin below
  } else if (
    parsed.protocol === "http:" &&
    isLoopbackHostname(parsed.hostname)
  ) {
    // loopback http allowed for offline tests only
  } else if (parsed.protocol === "http:") {
    throw new Error(
      "entitlement intakeUrl must use https (http allowed only for localhost)",
    );
  } else {
    throw new Error("entitlement intakeUrl must be http(s)");
  }
  // Reject userinfo / query / fragment to avoid credential leakage in URLs.
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error(
      "entitlement intakeUrl must not include userinfo, query, or fragment",
    );
  }
  if (isLoopbackHostname(parsed.hostname)) {
    return parsed;
  }
  const host = parsed.hostname.trim().toLowerCase();
  if (!ALLOWED_ENTITLEMENT_INTAKE_HOSTNAMES.has(host)) {
    throw new Error(`entitlement intakeUrl hostname not allowed (got ${host})`);
  }
  return parsed;
}

function parseEntitlementOutcome(json: unknown): EntitlementReportResult {
  if (!json || typeof json !== "object") {
    return {
      kind: "transport_error",
      message: "entitlement intake returned invalid JSON",
    };
  }
  const record = json as Record<string, unknown>;
  if (typeof record.kind !== "string") {
    return {
      kind: "transport_error",
      message: "entitlement intake returned invalid JSON",
    };
  }
  if (!ENTITLEMENT_OUTCOME_KINDS.has(record.kind)) {
    return {
      kind: "transport_error",
      message: `entitlement intake returned unknown kind: ${record.kind}`,
    };
  }
  return {
    kind: record.kind as EntitlementOutcomeKind,
    payment_id:
      typeof record.payment_id === "string" || record.payment_id === null
        ? (record.payment_id as string | null)
        : undefined,
    entitlement_id:
      typeof record.entitlement_id === "string" ||
      record.entitlement_id === null
        ? (record.entitlement_id as string | null)
        : undefined,
    reconcile_ticket_id:
      typeof record.reconcile_ticket_id === "string" ||
      record.reconcile_ticket_id === null
        ? (record.reconcile_ticket_id as string | null)
        : undefined,
    reused: typeof record.reused === "boolean" ? record.reused : undefined,
    message: typeof record.message === "string" ? record.message : undefined,
  };
}

/**
 * HMAC-SHA256 hex of `timestamp + "." + rawBody` (Autopilot A4 / PR #44 Lead 4).
 * Autopilot verifies when present; shared secret alone is not settle proof.
 * Never send the secret as a request header.
 */
export async function signEntitlementBody(
  secret: string,
  timestamp: string,
  rawBody: string,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const material = new TextEncoder().encode(`${timestamp}.${rawBody}`);
  const sig = await crypto.subtle.sign("HMAC", key, material);
  return [...new Uint8Array(sig)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * HTTP transport factory. Callers must inject `fetchImpl` — this source must
 * not invoke the global network API (validate-x402-config outbound forbid).
 *
 * PR #44 Lead 4: `sharedSecret` is required; headers are timestamp + HMAC only.
 */
export const CF_ACCESS_CLIENT_ID_HEADER = "CF-Access-Client-Id";
export const CF_ACCESS_CLIENT_SECRET_HEADER = "CF-Access-Client-Secret";

/**
 * Default Autopilot intake POST abort budget.
 * Gate 2 G6: observed paid response wall ≈5.0s matched the **previous
 * client** 5s abort (Access ALLOW + no nexus POST) — not a Cloudflare
 * platform hard kill. Bump to 10s so a slow Access→tunnel→nexus hop can
 * still complete as a controlled `entitlement_ledger_unavailable` 503 with
 * `entitlement_report_fail` logging. Worker HTTP request limits remain
 * well above this budget.
 */
export const DEFAULT_ENTITLEMENT_INTAKE_TIMEOUT_MS = 10_000;

export function createHttpEntitlementTransport(options: {
  fetchImpl: (
    input: RequestInfo | URL,
    init?: RequestInit,
  ) => Promise<Response>;
  /** Absolute Autopilot intake URL (POST settle evidence). */
  intakeUrl: string;
  /** Required shared secret for HMAC (never logged; never sent plaintext). */
  sharedSecret: string;
  /**
   * Optional Access service-token pair for intake behind Cloudflare Access.
   * When set, attaches CF-Access-Client-Id / CF-Access-Client-Secret.
   */
  accessServiceToken?: { clientId: string; clientSecret: string };
  timeoutMs?: number;
  /** Injected clock for tests (unix seconds string). */
  nowSeconds?: () => string;
}): EntitlementTransport {
  const {
    fetchImpl,
    intakeUrl,
    sharedSecret,
    accessServiceToken,
    timeoutMs = DEFAULT_ENTITLEMENT_INTAKE_TIMEOUT_MS,
    nowSeconds = () => String(Math.floor(Date.now() / 1000)),
  } = options;
  if (!sharedSecret || sharedSecret.trim().length === 0) {
    throw new Error(
      "entitlement sharedSecret is required for HTTP intake transport",
    );
  }
  const secret = sharedSecret.trim();
  const parsed = assertAllowedEntitlementIntakeUrl(intakeUrl);
  if (accessServiceToken) {
    const id = accessServiceToken.clientId.trim();
    const tok = accessServiceToken.clientSecret.trim();
    if (!id || !tok) {
      throw new Error(
        "entitlement accessServiceToken requires both clientId and clientSecret",
      );
    }
  }

  return {
    async postSettleEvidence(body, reportOptions) {
      assertValidSettleEvidenceWire(body);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const onAbort = () => controller.abort();
      reportOptions?.signal?.addEventListener("abort", onAbort, { once: true });
      try {
        const payload: Record<string, unknown> = { evidence: body };
        if (reportOptions?.deliverable !== undefined) {
          payload.deliverable = reportOptions.deliverable;
        }
        const rawBody = JSON.stringify(payload);
        const timestamp = nowSeconds();
        const headers: Record<string, string> = {
          "content-type": "application/json",
          accept: "application/json",
          "x-terrahash-entitlement-timestamp": timestamp,
          "x-terrahash-entitlement-signature": await signEntitlementBody(
            secret,
            timestamp,
            rawBody,
          ),
        };
        if (accessServiceToken) {
          headers[CF_ACCESS_CLIENT_ID_HEADER] =
            accessServiceToken.clientId.trim();
          headers[CF_ACCESS_CLIENT_SECRET_HEADER] =
            accessServiceToken.clientSecret.trim();
        }
        // Do not follow redirects: HMAC headers must not hop origins
        // or downgrade to http (Bugbot / TA-229). Workers do not implement
        // redirect:"error" (TypeError); use manual and treat 3xx as failure.
        const response = await fetchImpl(parsed.toString(), {
          method: "POST",
          headers,
          body: rawBody,
          signal: controller.signal,
          redirect: "manual",
        });
        if (!response.ok) {
          return {
            kind: "transport_error",
            message: `entitlement intake HTTP ${response.status}`,
          };
        }
        const json: unknown = await response.json();
        return parseEntitlementOutcome(json);
      } catch {
        return {
          kind: "transport_error",
          message: "entitlement intake request failed",
        };
      } finally {
        clearTimeout(timer);
        reportOptions?.signal?.removeEventListener("abort", onAbort);
      }
    },
  };
}

export class EntitlementClient {
  private readonly enabled: boolean;
  private readonly transport: EntitlementTransport;
  /** Only set when constructor/config provided a deliverable (incl. explicit null). */
  private readonly defaultDeliverable:
    Record<string, unknown> | null | undefined;

  constructor(config: EntitlementClientConfig) {
    this.enabled = config.enabled;
    this.transport = config.transport;
    // Preserve "omitted" vs explicit null — omit must not serialize as null.
    this.defaultDeliverable = config.deliverable;
  }

  get isEnabled(): boolean {
    return this.enabled;
  }

  /**
   * Report settle evidence to Autopilot. Fail closed when disabled.
   * Does not retry settle or mint MG JWTs.
   */
  async reportSettle(
    request: EntitlementReportRequest,
  ): Promise<EntitlementReportResult> {
    assertValidSettleEvidenceWire(request.evidence);
    if (!this.enabled) {
      return {
        kind: "disabled",
        message: "Autopilot entitlement reporter is disabled (fail closed)",
      };
    }
    const deliverable =
      request.deliverable !== undefined
        ? request.deliverable
        : this.defaultDeliverable;
    return this.transport.postSettleEvidence(request.evidence, {
      signal: request.signal,
      ...(deliverable !== undefined ? { deliverable } : {}),
    });
  }
}

/** Factory: disabled client (default for live Worker). */
export function createDisabledEntitlementClient(): EntitlementClient {
  return new EntitlementClient({
    enabled: false,
    transport: createDisabledEntitlementTransport(),
  });
}
