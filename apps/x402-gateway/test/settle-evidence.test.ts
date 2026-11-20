import { describe, expect, it, vi } from "vitest";
import {
  createDisabledEntitlementClient,
  createHttpEntitlementTransport,
  EntitlementClient,
  type EntitlementTransport,
} from "../src/entitlement-client";
import { buildPaidRoutes } from "../src/cdp";
import {
  DEFAULT_PRODUCT_PRICE,
  entitlementReportEnabled,
  NETWORK_BASE_SEPOLIA,
  PAID_PRODUCT_PATH,
  PAID_PRODUCT_ROUTE,
} from "../src/env";
import {
  deriveSettleStatus,
  digestPaymentPayloadMaterial,
  mapFacilitatorReceiptToSettleEvidence,
} from "../src/settle-evidence-mapper";
import {
  assertValidSettleEvidenceWire,
  serializeSettleEvidenceWire,
  SETTLE_EVIDENCE_SCHEMA_VERSION,
  usdMoneyToAtomicUsdc,
  type WorkerSettleEvidenceWire,
} from "../src/settle-evidence";

const PAY_TO = "0x52d046b281e630aA20f89E7e82d9B1F5cBc0CaC4";
const RESOURCE_URL =
  "https://terrahash-x402.example/v1/paid/insights/network-overview";
const RESOURCE_ID = "btc.network_overview";

function confirmedWire(
  overrides: Partial<WorkerSettleEvidenceWire> = {},
): WorkerSettleEvidenceWire {
  return {
    schema_version: SETTLE_EVIDENCE_SCHEMA_VERSION,
    facilitator: "cdp",
    network: NETWORK_BASE_SEPOLIA,
    amount: "10000",
    asset: "USDC",
    pay_to: PAY_TO,
    resource_url: RESOURCE_URL,
    resource_id: RESOURCE_ID,
    request_id: "req-1",
    settle_status: "confirmed",
    settle_id: "settle-abc",
    settle_tx_hash: "0xabc123",
    payment_payload_digest: null,
    idempotency_key: null,
    ...overrides,
  };
}

describe("settle evidence DTO (TA-218)", () => {
  it("converts $0.01 product price to atomic USDC 10000", () => {
    expect(usdMoneyToAtomicUsdc(DEFAULT_PRODUCT_PRICE)).toBe("10000");
    expect(usdMoneyToAtomicUsdc("$1")).toBe("1000000");
    expect(usdMoneyToAtomicUsdc("$0.001")).toBe("1000");
  });

  it("rejects confirmed wire without settle_id", () => {
    expect(() =>
      assertValidSettleEvidenceWire(
        confirmedWire({ settle_id: null }),
      ),
    ).toThrow(/settle_id/);
  });

  it("serializes a stable wire payload for Autopilot intake", () => {
    const json = serializeSettleEvidenceWire(confirmedWire());
    const parsed = JSON.parse(json) as WorkerSettleEvidenceWire;
    expect(parsed.schema_version).toBe(1);
    expect(parsed.facilitator).toBe("cdp");
    expect(parsed.amount).toBe("10000");
    expect(parsed.settle_status).toBe("confirmed");
    expect(parsed.settle_id).toBe("settle-abc");
  });
});

describe("facilitator receipt mapper", () => {
  it("maps a successful mocked settle receipt to confirmed wire", () => {
    const wire = mapFacilitatorReceiptToSettleEvidence({
      receipt: {
        success: true,
        settleId: "settle-abc",
        transaction: "0xAbC123",
        network: NETWORK_BASE_SEPOLIA,
      },
      network: NETWORK_BASE_SEPOLIA,
      price: DEFAULT_PRODUCT_PRICE,
      payTo: PAY_TO,
      resourceUrl: RESOURCE_URL,
      resourceId: RESOURCE_ID,
      requestId: "req-map-1",
    });
    expect(wire.settle_status).toBe("confirmed");
    expect(wire.settle_id).toBe("settle-abc");
    expect(wire.settle_tx_hash).toBe("0xabc123");
    expect(wire.amount).toBe("10000");
    expect(wire.resource_id).toBe(RESOURCE_ID);
  });

  it("maps timeout / indeterminate to unknown (reconcile path)", () => {
    expect(deriveSettleStatus({ status: "timeout" })).toBe("unknown");
    expect(deriveSettleStatus({})).toBe("unknown");
    const wire = mapFacilitatorReceiptToSettleEvidence({
      receipt: { status: "timeout" },
      network: NETWORK_BASE_SEPOLIA,
      price: DEFAULT_PRODUCT_PRICE,
      payTo: PAY_TO,
      resourceUrl: RESOURCE_URL,
      resourceId: RESOURCE_ID,
      requestId: "req-unknown",
      paymentPayloadDigest: "digest-1",
    });
    expect(wire.settle_status).toBe("unknown");
    expect(wire.settle_id).toBeNull();
    expect(wire.payment_payload_digest).toBe("digest-1");
  });

  it("maps explicit failure without charging semantics to failed", () => {
    const wire = mapFacilitatorReceiptToSettleEvidence({
      receipt: { success: false, settleId: "settle-fail" },
      network: NETWORK_BASE_SEPOLIA,
      price: DEFAULT_PRODUCT_PRICE,
      payTo: PAY_TO,
      resourceUrl: RESOURCE_URL,
      resourceId: RESOURCE_ID,
      requestId: "req-fail",
    });
    expect(wire.settle_status).toBe("failed");
  });

  it("digests payment payload material for unknown-path idempotency", async () => {
    const a = await digestPaymentPayloadMaterial("payload-a");
    const b = await digestPaymentPayloadMaterial("payload-a");
    const c = await digestPaymentPayloadMaterial("payload-b");
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("default-off entitlement client + offline Autopilot outcomes", () => {
  it("keeps reporting disabled by default", () => {
    expect(entitlementReportEnabled({})).toBe(false);
    expect(
      entitlementReportEnabled({ X402_ENTITLEMENT_REPORT_ENABLED: "true" }),
    ).toBe(true);
    const client = createDisabledEntitlementClient();
    expect(client.isEnabled).toBe(false);
  });

  it("fail-closes when disabled (no transport call)", async () => {
    const post = vi.fn();
    const transport: EntitlementTransport = {
      postSettleEvidence: post,
    };
    const client = new EntitlementClient({ enabled: false, transport });
    const result = await client.reportSettle({ evidence: confirmedWire() });
    expect(result.kind).toBe("disabled");
    expect(post).not.toHaveBeenCalled();
  });

  it("D4: mocked confirmed settle grants once", async () => {
    const grants = new Map<string, { payment_id: string; count: number }>();
    const transport: EntitlementTransport = {
      async postSettleEvidence(body) {
        assertValidSettleEvidenceWire(body);
        // Autopilot seals via from_facilitator_receipt; Worker only sends wire.
        const paymentId = `cdp:${body.network}:settle:${body.settle_id}`;
        const existing = grants.get(paymentId);
        if (existing) {
          return {
            kind: "replayed",
            payment_id: existing.payment_id,
            reused: true,
            message: "idempotent replay",
          };
        }
        grants.set(paymentId, { payment_id: paymentId, count: 1 });
        return {
          kind: "granted",
          payment_id: paymentId,
          entitlement_id: "ent-1",
          reused: false,
          message: "settle confirmed; purchase granted",
        };
      },
    };
    const client = new EntitlementClient({ enabled: true, transport });
    const evidence = mapFacilitatorReceiptToSettleEvidence({
      receipt: {
        success: true,
        settleId: "settle-d4",
        transaction: "0xdeadbeef",
      },
      network: NETWORK_BASE_SEPOLIA,
      price: DEFAULT_PRODUCT_PRICE,
      payTo: PAY_TO,
      resourceUrl: RESOURCE_URL,
      resourceId: RESOURCE_ID,
      requestId: "req-d4",
    });
    const first = await client.reportSettle({
      evidence,
      deliverable: { resource: RESOURCE_ID, status: "ok" },
    });
    expect(first.kind).toBe("granted");
    expect(first.payment_id).toBe(
      `cdp:${NETWORK_BASE_SEPOLIA}:settle:settle-d4`,
    );
    expect(grants.size).toBe(1);
  });

  it("D5: retry recovers same purchase without second grant", async () => {
    let grantCount = 0;
    const transport: EntitlementTransport = {
      async postSettleEvidence(body) {
        const paymentId = `cdp:${body.network}:settle:${body.settle_id}`;
        if (grantCount === 0) {
          grantCount += 1;
          return {
            kind: "granted",
            payment_id: paymentId,
            entitlement_id: "ent-retry",
            reused: false,
          };
        }
        return {
          kind: "replayed",
          payment_id: paymentId,
          entitlement_id: "ent-retry",
          reused: true,
          message: "idempotent replay of committed deliverable",
        };
      },
    };
    const client = new EntitlementClient({ enabled: true, transport });
    const evidence = confirmedWire({
      settle_id: "settle-retry",
      request_id: "req-retry",
    });
    const first = await client.reportSettle({
      evidence,
      deliverable: { ok: true },
    });
    const second = await client.reportSettle({
      evidence,
      deliverable: { ok: true },
    });
    expect(first.kind).toBe("granted");
    expect(second.kind).toBe("replayed");
    expect(second.reused).toBe(true);
    expect(second.payment_id).toBe(first.payment_id);
    expect(grantCount).toBe(1);
  });

  it("D6: unknown settle queues reconcile without purchase", async () => {
    const transport: EntitlementTransport = {
      async postSettleEvidence(body) {
        expect(body.settle_status).toBe("unknown");
        return {
          kind: "reconcile",
          payment_id: null,
          reconcile_ticket_id: "ticket-1",
          reused: false,
          message: "unknown settle status; queued for reconciliation (no recharge)",
        };
      },
    };
    const client = new EntitlementClient({ enabled: true, transport });
    const evidence = mapFacilitatorReceiptToSettleEvidence({
      receipt: { status: "timeout" },
      network: NETWORK_BASE_SEPOLIA,
      price: DEFAULT_PRODUCT_PRICE,
      payTo: PAY_TO,
      resourceUrl: RESOURCE_URL,
      resourceId: RESOURCE_ID,
      requestId: "req-d6",
      paymentPayloadDigest: "payload-digest-d6",
    });
    const outcome = await client.reportSettle({ evidence });
    expect(outcome.kind).toBe("reconcile");
    expect(outcome.payment_id ?? null).toBeNull();
    expect(outcome.reconcile_ticket_id).toBe("ticket-1");
    expect(outcome.message).toMatch(/no recharge/i);
  });

  it("HTTP transport posts evidence JSON via injected fetchImpl", async () => {
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as {
        evidence: WorkerSettleEvidenceWire;
        deliverable: Record<string, unknown>;
      };
      expect(body.evidence.settle_id).toBe("settle-http");
      expect(body.deliverable).toEqual({ status: "ok" });
      return new Response(
        JSON.stringify({
          kind: "granted",
          payment_id: "cdp:eip155:84532:settle:settle-http",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
    const transport = createHttpEntitlementTransport({
      fetchImpl,
      intakeUrl: "https://autopilot.example/v1/entitlement/cdp-settle",
    });
    const client = new EntitlementClient({ enabled: true, transport });
    const result = await client.reportSettle({
      evidence: confirmedWire({ settle_id: "settle-http" }),
      deliverable: { status: "ok" },
    });
    expect(result.kind).toBe("granted");
    expect(fetchImpl).toHaveBeenCalledOnce();
  });
});

describe("product settle registration stays off", () => {
  it("does not settle-register the product route on the live Worker", () => {
    const routes = buildPaidRoutes({
      apiKeyId: "organizations/test/apiKeys/test",
      apiKeySecret: "test-secret",
      facilitatorEndpoint: "https://api.cdp.coinbase.com/platform/v2/x402",
      payToAddress: "0x00000000000000000000000000000000000000aA",
      network: NETWORK_BASE_SEPOLIA,
      price: "$0.01",
      productPrice: DEFAULT_PRODUCT_PRICE,
      productEnabled: false,
      productDeliveryReady: false,
    });
    expect(PAID_PRODUCT_ROUTE in routes).toBe(false);
    expect(Object.keys(routes).some((k) => k.includes(PAID_PRODUCT_PATH))).toBe(
      false,
    );
  });
});
