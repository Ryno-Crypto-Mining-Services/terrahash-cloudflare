/**
 * Facilitator Bazaar outcome from settle/verify.
 *
 * x402 spec §7.2.1: `EXTENSION-RESPONSES` is a resource-server sidechannel.
 * It is not part of the buyer-facing body and must not be forwarded.
 * `@x402/core` copies the decoded header onto `extensionResponses` and
 * strips that field in `encodePaymentResponseHeader`.
 */

const BAZAAR_STATUSES = ["success", "processing", "rejected"] as const;

type BazaarStatus = (typeof BAZAAR_STATUSES)[number];

export type BazaarExtensionPhase = "verify" | "settle";

export type FacilitatorExtensionCarrier = {
  extensionResponses?: Record<string, unknown> | null;
  extensions?: Record<string, unknown> | null;
};

export type BazaarExtensionLog = {
  outcome: "accepted" | "rejected" | "absent";
  status: BazaarStatus | "absent";
  source: "extension-responses" | "extensions" | "none";
  reason: string;
};

function isBazaarStatus(value: string): value is BazaarStatus {
  return (BAZAAR_STATUSES as readonly string[]).includes(value);
}

function outcomeFor(status: BazaarStatus): "accepted" | "rejected" {
  switch (status) {
    case "success":
    case "processing":
      return "accepted";
    case "rejected":
      return "rejected";
    default: {
      const _exhaustive: never = status;
      return _exhaustive;
    }
  }
}

function readStatus(
  bag: unknown,
): { status: BazaarStatus; reason: unknown } | null {
  if (!bag || typeof bag !== "object" || Array.isArray(bag)) {
    return null;
  }
  const bazaar = (bag as Record<string, unknown>).bazaar;
  if (!bazaar || typeof bazaar !== "object" || Array.isArray(bazaar)) {
    return null;
  }
  const record = bazaar as Record<string, unknown>;
  const status = record.status;
  if (typeof status !== "string" || !isBazaarStatus(status)) {
    return null;
  }
  return { status, reason: record.rejectedReason };
}

/** Keep log lines single-field and free of credentials or raw header bytes. */
export function sanitizeBazaarReason(value: unknown): string {
  if (typeof value !== "string") {
    return "-";
  }
  // Compact JWS is three segments and compact JWE is five. Try five first so
  // the ciphertext and authentication tag are not left in the log.
  const cleaned = value
    .replace(
      /eyJ[A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]*){4}|eyJ[A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]*){2}/g,
      "redacted",
    )
    .replace(/[A-Za-z0-9+/]{40,}={0,2}/g, "redacted")
    .replace(/[^A-Za-z0-9 ._:/+-]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160);
  return cleaned.length > 0 ? cleaned : "-";
}

function sanitizeRequestId(requestId: string): string {
  const cleaned = requestId.replace(/[^A-Za-z0-9_.:-]/g, "_").slice(0, 80);
  return cleaned.length > 0 ? cleaned : "-";
}

/**
 * Prefer the `EXTENSION-RESPONSES` sidechannel. Fall back to a settle JSON
 * `extensions.bazaar.status` when the header was folded into the body.
 * Discovery declarations (`info` / `schema` without `status`) are not an outcome.
 */
export function readBazaarExtensionLog(
  carrier: FacilitatorExtensionCarrier,
): BazaarExtensionLog {
  const fromSidechannel = readStatus(carrier.extensionResponses);
  if (fromSidechannel) {
    return {
      outcome: outcomeFor(fromSidechannel.status),
      status: fromSidechannel.status,
      source: "extension-responses",
      reason:
        fromSidechannel.status === "rejected"
          ? sanitizeBazaarReason(fromSidechannel.reason)
          : "-",
    };
  }
  const fromBody = readStatus(carrier.extensions);
  if (fromBody) {
    return {
      outcome: outcomeFor(fromBody.status),
      status: fromBody.status,
      source: "extensions",
      reason:
        fromBody.status === "rejected"
          ? sanitizeBazaarReason(fromBody.reason)
          : "-",
    };
  }
  return {
    outcome: "absent",
    status: "absent",
    source: "none",
    reason: "-",
  };
}

export function logBazaarExtension(input: {
  phase: BazaarExtensionPhase;
  requestId: string;
  carrier: FacilitatorExtensionCarrier;
  logWhenAbsent: boolean;
}): void {
  const fields = readBazaarExtensionLog(input.carrier);
  if (fields.outcome === "absent" && !input.logWhenAbsent) {
    return;
  }
  const phase: BazaarExtensionPhase = input.phase;
  console.info(
    `[x402-session] event=bazaar_extension phase=${phase} request_id=${sanitizeRequestId(input.requestId)} outcome=${fields.outcome} status=${fields.status} source=${fields.source} reason=${fields.reason}`,
  );
}
