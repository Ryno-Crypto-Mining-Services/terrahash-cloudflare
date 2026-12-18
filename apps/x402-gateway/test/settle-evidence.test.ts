import { describe, expect, it, vi } from "vitest";
import {
  assertAllowedEntitlementIntakeUrl,
  createDisabledEntitlementClient,
  createHttpEntitlementTransport,
  DEFAULT_ENTITLEMENT_INTAKE_TIMEOUT_MS,
  EntitlementClient,
  type EntitlementTransport,
} from "../src/entitlement-client";
import { buildPaidRoutes } from "../src/cdp";
import {
  DEFAULT_PRODUCT_PRICE,
  entitlementReportEnabled,
  NETWORK_BASE_MAINNET,
  NETWORK_BASE_SEPOLIA,
  PAID_PRODUCT_PATH,
  PAID_PRODUCT_ROUTE,
} from "../src/env";
import {
  deriveSettleStatus,
  digestPaymentPayloadMaterial,
  mapFacilitatorReceiptToSettleEvidence,
  resolveEvidenceNetwork,
} from "../src/settle-evidence-mapper";
import {
  assertValidSettleEvidenceWire,
  serializeSettleEvidenceWire,
  SETTLE_EVIDENCE_SCHEMA_VERSION,
  usdMoneyToAtomicUsdc,
  type WorkerSettleEvidenceWire,
} from "../src/settle-evidence";

const PAY_TO = "0x01c212d62800Dcf8aF19f5E8b5b62C59096b22C6";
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
      assertValidSettleEvidenceWire(confirmedWire({ settle_id: null })),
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
    const tx = `0x${"ab".repeat(32)}`;
    const wire = mapFacilitatorReceiptToSettleEvidence({
      receipt: {
        success: true,
        settleId: "settle-abc",
        transaction: tx,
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
    // Valid tx canonicalizes settle_id (PR #45 Lead 2); settleId alone is fallback.
    expect(wire.settle_id).toBe(`tx:${tx}`);
    expect(wire.settle_tx_hash).toBe(tx);
    expect(wire.amount).toBe("10000");
    expect(wire.resource_id).toBe(RESOURCE_ID);
  });

  it("PR #46 Lead 1: settleId + malformed tx does not confirm (no bare settleId key)", () => {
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
      requestId: "req-map-sid-only",
      paymentPayloadDigest: "digest-sid-only",
    });
    expect(wire.settle_status).toBe("unknown");
    expect(wire.settle_id).toBeNull();
    expect(wire.settle_tx_hash).toBeNull();
  });

  it("PR #46 Lead 1: settleId-only then valid tx-only cannot dual-key", () => {
    const tx = `0x${"cd".repeat(32)}`;
    const withSidBadTx = mapFacilitatorReceiptToSettleEvidence({
      receipt: { success: true, settleId: "sid-1", transaction: "0xABC" },
      network: NETWORK_BASE_SEPOLIA,
      price: DEFAULT_PRODUCT_PRICE,
      payTo: PAY_TO,
      resourceUrl: RESOURCE_URL,
      resourceId: RESOURCE_ID,
      requestId: "req-dual-a",
      paymentPayloadDigest: "digest-dual-a",
    });
    const txOnly = mapFacilitatorReceiptToSettleEvidence({
      receipt: { success: true, transaction: tx },
      network: NETWORK_BASE_SEPOLIA,
      price: DEFAULT_PRODUCT_PRICE,
      payTo: PAY_TO,
      resourceUrl: RESOURCE_URL,
      resourceId: RESOURCE_ID,
      requestId: "req-dual-b",
    });
    expect(withSidBadTx.settle_status).toBe("unknown");
    expect(withSidBadTx.settle_id).toBeNull();
    expect(txOnly.settle_status).toBe("confirmed");
    expect(txOnly.settle_id).toBe(`tx:${tx}`);
  });

  it("PR #46 Lead 1: settleId looking like tx:… without valid receipt tx is ignored", () => {
    const tx = `0x${"ef".repeat(32)}`;
    const wire = mapFacilitatorReceiptToSettleEvidence({
      receipt: { success: true, settleId: `tx:${tx}` },
      network: NETWORK_BASE_SEPOLIA,
      price: DEFAULT_PRODUCT_PRICE,
      payTo: PAY_TO,
      resourceUrl: RESOURCE_URL,
      resourceId: RESOURCE_ID,
      requestId: "req-collide",
      paymentPayloadDigest: "digest-collide",
    });
    expect(wire.settle_status).toBe("unknown");
    expect(wire.settle_id).toBeNull();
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

  it("TA-250: CDP success with tx and no settleId confirms via tx:{hash}", () => {
    const tx = `0x${"ab".repeat(32)}`;
    const wire = mapFacilitatorReceiptToSettleEvidence({
      receipt: {
        success: true,
        transaction: `0x${"AB".repeat(32)}`,
        network: NETWORK_BASE_SEPOLIA,
      },
      network: NETWORK_BASE_SEPOLIA,
      price: DEFAULT_PRODUCT_PRICE,
      payTo: PAY_TO,
      resourceUrl: RESOURCE_URL,
      resourceId: RESOURCE_ID,
      requestId: "req-bugbot-settleid",
      paymentPayloadDigest: "digest-no-settle-id",
    });
    // @x402 SettleResponse has no settleId; valid transaction is the settle identity.
    expect(wire.settle_status).toBe("confirmed");
    expect(wire.settle_id).toBe(`tx:${tx}`);
    expect(wire.settle_tx_hash).toBe(tx);
  });

  it("PR #45 Lead 1: malformed tx cannot become confirmed grant key", () => {
    for (const transaction of ["x", "0xABC ", "0xdeadbeef", "not-a-hash"]) {
      const wire = mapFacilitatorReceiptToSettleEvidence({
        receipt: { success: true, transaction },
        network: NETWORK_BASE_SEPOLIA,
        price: DEFAULT_PRODUCT_PRICE,
        payTo: PAY_TO,
        resourceUrl: RESOURCE_URL,
        resourceId: RESOURCE_ID,
        requestId: "req-lead1-malformed",
        paymentPayloadDigest: "digest-lead1",
      });
      expect(wire.settle_status).toBe("unknown");
      expect(wire.settle_id).toBeNull();
      expect(wire.settle_tx_hash).toBeNull();
    }
  });

  it("PR #45 Lead 2: valid tx canonicalizes settle_id even when settleId present", () => {
    const tx = `0x${"cd".repeat(32)}`;
    const withSid = mapFacilitatorReceiptToSettleEvidence({
      receipt: { success: true, settleId: "sid-1", transaction: tx },
      network: NETWORK_BASE_SEPOLIA,
      price: DEFAULT_PRODUCT_PRICE,
      payTo: PAY_TO,
      resourceUrl: RESOURCE_URL,
      resourceId: RESOURCE_ID,
      requestId: "req-lead2-a",
    });
    const txOnly = mapFacilitatorReceiptToSettleEvidence({
      receipt: { success: true, transaction: tx },
      network: NETWORK_BASE_SEPOLIA,
      price: DEFAULT_PRODUCT_PRICE,
      payTo: PAY_TO,
      resourceUrl: RESOURCE_URL,
      resourceId: RESOURCE_ID,
      requestId: "req-lead2-b",
    });
    expect(withSid.settle_status).toBe("confirmed");
    expect(txOnly.settle_status).toBe("confirmed");
    expect(withSid.settle_id).toBe(`tx:${tx}`);
    expect(txOnly.settle_id).toBe(`tx:${tx}`);
    expect(withSid.settle_id).toBe(txOnly.settle_id);
  });

  it("TA-250: confirmed success with neither settleId nor tx stays unknown", () => {
    const wire = mapFacilitatorReceiptToSettleEvidence({
      receipt: {
        success: true,
        network: NETWORK_BASE_SEPOLIA,
      },
      network: NETWORK_BASE_SEPOLIA,
      price: DEFAULT_PRODUCT_PRICE,
      payTo: PAY_TO,
      resourceUrl: RESOURCE_URL,
      resourceId: RESOURCE_ID,
      requestId: "req-no-identity",
      paymentPayloadDigest: "digest-no-identity",
    });
    expect(wire.settle_status).toBe("unknown");
    expect(wire.settle_id).toBeNull();
    expect(wire.settle_tx_hash).toBeNull();
  });

  it("TA-229 Lead 4: failure indicators win over settleStatus confirmed", () => {
    expect(
      deriveSettleStatus({
        settleStatus: "confirmed",
        success: false,
        status: "error",
      }),
    ).toBe("failed");
    const wire = mapFacilitatorReceiptToSettleEvidence({
      receipt: {
        settleStatus: "confirmed",
        success: false,
        status: "error",
        settleId: "settle-inconsistent",
      },
      network: NETWORK_BASE_SEPOLIA,
      price: DEFAULT_PRODUCT_PRICE,
      payTo: PAY_TO,
      resourceUrl: RESOURCE_URL,
      resourceId: RESOURCE_ID,
      requestId: "req-lead4",
    });
    expect(wire.settle_status).toBe("failed");
  });

  it("TA-229 Lead 2: rejects receipt network that differs from configured", () => {
    expect(() =>
      resolveEvidenceNetwork(NETWORK_BASE_MAINNET, NETWORK_BASE_SEPOLIA),
    ).toThrow(/does not match configured network/);
    expect(() =>
      mapFacilitatorReceiptToSettleEvidence({
        receipt: {
          success: true,
          settleId: "settle-net",
          network: NETWORK_BASE_SEPOLIA,
        },
        network: NETWORK_BASE_MAINNET,
        price: DEFAULT_PRODUCT_PRICE,
        payTo: PAY_TO,
        resourceUrl: RESOURCE_URL,
        resourceId: RESOURCE_ID,
        requestId: "req-lead2",
      }),
    ).toThrow(/does not match configured network/);
  });

  it("TA-229 Lead 3: prefers receipt amount/payTo when present", () => {
    const wire = mapFacilitatorReceiptToSettleEvidence({
      receipt: {
        success: true,
        settleId: "settle-amt",
        amount: "20000",
        payTo: "0x00000000000000000000000000000000000000bb",
      },
      network: NETWORK_BASE_SEPOLIA,
      price: DEFAULT_PRODUCT_PRICE,
      payTo: PAY_TO,
      resourceUrl: RESOURCE_URL,
      resourceId: RESOURCE_ID,
      requestId: "req-lead3",
    });
    expect(wire.amount).toBe("20000");
    expect(wire.pay_to.toLowerCase()).toBe(
      "0x00000000000000000000000000000000000000bb",
    );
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
    const tx = `0x${"d4".repeat(32)}`;
    const evidence = mapFacilitatorReceiptToSettleEvidence({
      receipt: {
        success: true,
        settleId: "settle-d4",
        transaction: tx,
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
      `cdp:${NETWORK_BASE_SEPOLIA}:settle:tx:${tx}`,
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
          message:
            "unknown settle status; queued for reconciliation (no recharge)",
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
    const fetchImpl = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as {
          evidence: WorkerSettleEvidenceWire;
          deliverable: Record<string, unknown>;
        };
        expect(body.evidence.settle_id).toBe("settle-http");
        expect(body.deliverable).toEqual({ status: "ok" });
        expect(init?.redirect).toBe("manual");
        return new Response(
          JSON.stringify({
            kind: "granted",
            payment_id: "cdp:eip155:84532:settle:settle-http",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    );
    const transport = createHttpEntitlementTransport({
      fetchImpl,
      intakeUrl: "https://origin.api.rynocrypto.com/v1/entitlement/cdp-settle",
      sharedSecret: "http-test-secret",
    });
    const client = new EntitlementClient({ enabled: true, transport });
    const result = await client.reportSettle({
      evidence: confirmedWire({ settle_id: "settle-http" }),
      deliverable: { status: "ok" },
    });
    expect(result.kind).toBe("granted");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("Bugbot: fetch uses redirect:manual (Workers reject error)", async () => {
    const fetchImpl = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        expect(init?.redirect).toBe("manual");
        const headers = init?.headers as Record<string, string>;
        // Autopilot #60 / PR #44 Lead 4: HMAC only — no plaintext secret.
        expect(headers["x-terrahash-entitlement-secret"]).toBeUndefined();
        expect(headers["x-terrahash-entitlement-timestamp"]).toBe("1700000001");
        expect(headers["x-terrahash-entitlement-signature"]).toMatch(
          /^[0-9a-f]{64}$/,
        );
        return new Response(JSON.stringify({ kind: "granted" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    );
    const transport = createHttpEntitlementTransport({
      fetchImpl,
      intakeUrl: "https://origin.api.rynocrypto.com/v1/entitlement/cdp-settle",
      sharedSecret: "redirect-secret",
      nowSeconds: () => "1700000001",
    });
    const client = new EntitlementClient({ enabled: true, transport });
    await client.reportSettle({
      evidence: confirmedWire({ settle_id: "settle-redir" }),
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("TA-252: Access service-token headers attach when provided", async () => {
    const fetchImpl = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        const headers = init?.headers as Record<string, string>;
        expect(headers["CF-Access-Client-Id"]).toBe("access-client-id");
        expect(headers["CF-Access-Client-Secret"]).toBe("access-client-secret");
        expect(headers["x-terrahash-entitlement-signature"]).toMatch(
          /^[0-9a-f]{64}$/,
        );
        return new Response(JSON.stringify({ kind: "replayed" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    );
    const transport = createHttpEntitlementTransport({
      fetchImpl,
      intakeUrl: "https://origin.api.rynocrypto.com/v1/entitlement/cdp-settle",
      sharedSecret: "access-hmac-secret",
      accessServiceToken: {
        clientId: "access-client-id",
        clientSecret: "access-client-secret",
      },
      nowSeconds: () => "1700000003",
    });
    const client = new EntitlementClient({ enabled: true, transport });
    const result = await client.reportSettle({
      evidence: confirmedWire({ settle_id: "tx:0xabc" }),
    });
    expect(result.kind).toBe("replayed");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("Bugbot: 3xx under redirect:manual fails closed (no header follow)", async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(null, {
          status: 302,
          headers: { location: "http://evil.example/steal" },
        }),
    );
    const transport = createHttpEntitlementTransport({
      fetchImpl,
      intakeUrl: "https://origin.api.rynocrypto.com/v1/entitlement/cdp-settle",
      sharedSecret: "redirect-secret",
      nowSeconds: () => "1700000002",
    });
    const client = new EntitlementClient({ enabled: true, transport });
    const result = await client.reportSettle({
      evidence: confirmedWire({ settle_id: "settle-302" }),
    });
    expect(result.kind).toBe("transport_error");
    expect(result.message).toMatch(/HTTP 302/);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("Bugbot: omitted deliverable is absent from JSON (not null)", async () => {
    const fetchImpl = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        expect(Object.prototype.hasOwnProperty.call(body, "deliverable")).toBe(
          false,
        );
        return new Response(JSON.stringify({ kind: "granted" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    );
    const transport = createHttpEntitlementTransport({
      fetchImpl,
      intakeUrl: "https://origin.api.rynocrypto.com/v1/entitlement/cdp-settle",
      sharedSecret: "deliverable-test-secret",
    });
    const client = new EntitlementClient({ enabled: true, transport });
    const result = await client.reportSettle({
      evidence: confirmedWire({ settle_id: "settle-no-deliverable" }),
    });
    expect(result.kind).toBe("granted");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("TA-229 Lead 1: rejects non-loopback http intakeUrl", () => {
    expect(() =>
      assertAllowedEntitlementIntakeUrl(
        "http://evil.example/v1/entitlement/cdp-settle",
      ),
    ).toThrow(/must use https/);
    expect(() =>
      createHttpEntitlementTransport({
        fetchImpl: vi.fn(),
        intakeUrl: "http://evil.example/v1/entitlement/cdp-settle",
        sharedSecret: "unused-when-url-rejected",
      }),
    ).toThrow(/must use https/);
    expect(
      assertAllowedEntitlementIntakeUrl(
        "http://localhost:8787/v1/entitlement/cdp-settle",
      ).hostname,
    ).toBe("localhost");
  });

  it("TA-255 / PR #47 Lead 1: rejects non-pinned https intake hostname", () => {
    expect(() =>
      assertAllowedEntitlementIntakeUrl(
        "https://evil.example/v1/entitlement/cdp-settle",
      ),
    ).toThrow(/hostname not allowed/);
    expect(() =>
      createHttpEntitlementTransport({
        fetchImpl: vi.fn(),
        intakeUrl: "https://evil.example/v1/entitlement/cdp-settle",
        sharedSecret: "hmac-secret",
        accessServiceToken: {
          clientId: "access-client-id",
          clientSecret: "access-client-secret",
        },
      }),
    ).toThrow(/hostname not allowed/);
    expect(
      assertAllowedEntitlementIntakeUrl(
        "https://origin.api.rynocrypto.com/v1/entitlement/cdp-settle",
      ).hostname,
    ).toBe("origin.api.rynocrypto.com");
  });

  it("PR #44 Lead 4 / Autopilot #60: HMAC+timestamp only (no plaintext secret)", async () => {
    const fetchImpl = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        const headers = init?.headers as Record<string, string>;
        expect(headers["x-terrahash-entitlement-secret"]).toBeUndefined();
        expect(headers["x-terrahash-entitlement-timestamp"]).toBe("1700000000");
        expect(headers["x-terrahash-entitlement-signature"]).toMatch(
          /^[0-9a-f]{64}$/,
        );
        return new Response(JSON.stringify({ kind: "granted" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    );
    const transport = createHttpEntitlementTransport({
      fetchImpl,
      intakeUrl: "https://origin.api.rynocrypto.com/v1/entitlement/cdp-settle",
      sharedSecret: "test-secret",
      nowSeconds: () => "1700000000",
    });
    const client = new EntitlementClient({ enabled: true, transport });
    const result = await client.reportSettle({
      evidence: confirmedWire({ settle_id: "settle-sig" }),
    });
    expect(result.kind).toBe("granted");
  });

  it("PR #44 Lead 4: HTTP transport requires sharedSecret", () => {
    expect(() =>
      createHttpEntitlementTransport({
        fetchImpl: vi.fn(),
        intakeUrl:
          "https://origin.api.rynocrypto.com/v1/entitlement/cdp-settle",
        sharedSecret: "",
      }),
    ).toThrow(/sharedSecret is required/);
  });

  it("rejects unknown intake outcome kinds", async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ kind: "totally-bogus" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    const transport = createHttpEntitlementTransport({
      fetchImpl,
      intakeUrl: "https://origin.api.rynocrypto.com/v1/entitlement/cdp-settle",
      sharedSecret: "bogus-test-secret",
    });
    const client = new EntitlementClient({ enabled: true, transport });
    const result = await client.reportSettle({
      evidence: confirmedWire({ settle_id: "settle-bogus" }),
    });
    expect(result.kind).toBe("transport_error");
    expect(result.message).toMatch(/unknown kind/);
  });

  it("Gate 2 G6: default intake abort budget is 10s", async () => {
    expect(DEFAULT_ENTITLEMENT_INTAKE_TIMEOUT_MS).toBe(10_000);
    // Only fake timer APIs so SubtleCrypto HMAC + Promise microtasks still run.
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
    });
    try {
      let seenSignal: AbortSignal | undefined;
      const fetchImpl = vi.fn(
        (_input: RequestInfo | URL, init?: RequestInit) => {
          const signal = init?.signal ?? undefined;
          seenSignal = signal;
          // Real fetch rejects on abort; a bare never-resolving Promise would hang.
          return new Promise<Response>((_resolve, reject) => {
            const onAbort = () => {
              reject(
                Object.assign(new Error("aborted"), { name: "AbortError" }),
              );
            };
            if (signal?.aborted) {
              onAbort();
              return;
            }
            signal?.addEventListener("abort", onAbort, { once: true });
          });
        },
      );
      const transport = createHttpEntitlementTransport({
        fetchImpl,
        intakeUrl:
          "https://origin.api.rynocrypto.com/v1/entitlement/cdp-settle",
        sharedSecret: "timeout-secret",
        // omit timeoutMs — exercise DEFAULT_ENTITLEMENT_INTAKE_TIMEOUT_MS
      });
      const pending = transport.postSettleEvidence(
        confirmedWire({ settle_id: "settle-timeout" }),
      );
      await vi.waitFor(() => {
        expect(fetchImpl).toHaveBeenCalled();
      });
      expect(seenSignal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(DEFAULT_ENTITLEMENT_INTAKE_TIMEOUT_MS);
      const result = await pending;
      expect(result.kind).toBe("transport_error");
      expect(result.message).toBe("entitlement intake request failed");
      expect(seenSignal?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("product settle registration gating (TA-221)", () => {
  const baseConfig = {
    apiKeyId: "organizations/test/apiKeys/test",
    apiKeySecret: "test-secret",
    facilitatorEndpoint: "https://api.cdp.coinbase.com/platform/v2/x402",
    payToAddress: "0x00000000000000000000000000000000000000aA" as `0x${string}`,
    network: NETWORK_BASE_SEPOLIA,
    price: "$0.01",
    productPrice: DEFAULT_PRODUCT_PRICE,
  };

  it("does not settle-register the product route when flags are off", () => {
    const routes = buildPaidRoutes({
      ...baseConfig,
      productEnabled: false,
      productDeliveryReady: false,
    });
    expect(PAID_PRODUCT_ROUTE in routes).toBe(false);
    expect(Object.keys(routes).some((k) => k.includes(PAID_PRODUCT_PATH))).toBe(
      false,
    );
  });

  it("settle-registers product at productPrice when dual flags are on", () => {
    const routes = buildPaidRoutes({
      ...baseConfig,
      productEnabled: true,
      productDeliveryReady: true,
    });
    expect(PAID_PRODUCT_ROUTE in routes).toBe(true);
    expect(routes[PAID_PRODUCT_ROUTE]?.accepts.price).toBe(
      DEFAULT_PRODUCT_PRICE,
    );
  });

  it("Gate B1: dual flags on eip155:8453 settle-register product", () => {
    const routes = buildPaidRoutes({
      ...baseConfig,
      network: NETWORK_BASE_MAINNET,
      productEnabled: true,
      productDeliveryReady: true,
    });
    expect(PAID_PRODUCT_ROUTE in routes).toBe(true);
    expect(routes).toHaveProperty("GET /v1/paid/insights/network-overview");
    expect(routes[PAID_PRODUCT_ROUTE]?.accepts.network).toBe(
      NETWORK_BASE_MAINNET,
    );
    expect(routes[PAID_PRODUCT_ROUTE]?.accepts.price).toBe(
      DEFAULT_PRODUCT_PRICE,
    );
  });
});
