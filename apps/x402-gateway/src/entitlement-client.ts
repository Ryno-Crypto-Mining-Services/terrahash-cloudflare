/**
 * Default-off Autopilot entitlement reporter (TA-218).
 *
 * Posts Worker settle-evidence wire JSON to Autopilot intake. Uses an injected
 * transport so this module never invokes the global network API (x402
 * outbound-fetch forbid). Live HTTP transport is constructed by callers that
 * inject a fetchImpl once Autopilot intake URL + auth are approved.
 *
 * Default: disabled → fail closed (no report). Product settle registration
 * remains off; this client is not wired into the live product route.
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

/**
 * HTTP transport factory. Callers must inject `fetchImpl` — this source must
 * not invoke the global network API (validate-x402-config outbound forbid).
 */
export function createHttpEntitlementTransport(options: {
  fetchImpl: (
    input: RequestInfo | URL,
    init?: RequestInit,
  ) => Promise<Response>;
  /** Absolute Autopilot intake URL (POST settle evidence). */
  intakeUrl: string;
  /** Optional shared secret header value (name fixed; never log). */
  sharedSecret?: string;
  timeoutMs?: number;
}): EntitlementTransport {
  const { fetchImpl, intakeUrl, sharedSecret, timeoutMs = 5_000 } = options;
  let parsed: URL;
  try {
    parsed = new URL(intakeUrl);
  } catch {
    throw new Error("entitlement intakeUrl must be an absolute URL");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("entitlement intakeUrl must be http(s)");
  }
  // Reject userinfo / query / fragment to avoid credential leakage in URLs.
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error(
      "entitlement intakeUrl must not include userinfo, query, or fragment",
    );
  }

  return {
    async postSettleEvidence(body, reportOptions) {
      assertValidSettleEvidenceWire(body);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const onAbort = () => controller.abort();
      reportOptions?.signal?.addEventListener("abort", onAbort, { once: true });
      try {
        const headers: Record<string, string> = {
          "content-type": "application/json",
          accept: "application/json",
        };
        if (sharedSecret && sharedSecret.length > 0) {
          headers["x-terrahash-entitlement-secret"] = sharedSecret;
        }
        const payload: Record<string, unknown> = { evidence: body };
        if (reportOptions?.deliverable !== undefined) {
          payload.deliverable = reportOptions.deliverable;
        }
        const response = await fetchImpl(parsed.toString(), {
          method: "POST",
          headers,
          body: JSON.stringify(payload),
          signal: controller.signal,
        });
        if (!response.ok) {
          return {
            kind: "transport_error",
            message: `entitlement intake HTTP ${response.status}`,
          };
        }
        const json = (await response.json()) as EntitlementReportResult;
        if (!json || typeof json.kind !== "string") {
          return {
            kind: "transport_error",
            message: "entitlement intake returned invalid JSON",
          };
        }
        return json;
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
  private readonly defaultDeliverable: Record<string, unknown> | null;

  constructor(config: EntitlementClientConfig) {
    this.enabled = config.enabled;
    this.transport = config.transport;
    this.defaultDeliverable = config.deliverable ?? null;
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
    const deliverable = request.deliverable ?? this.defaultDeliverable;
    return this.transport.postSettleEvidence(request.evidence, {
      signal: request.signal,
      deliverable,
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
