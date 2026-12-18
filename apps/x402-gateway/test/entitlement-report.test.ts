/**
 * F-02 / Gate 2 offline: mocked settle → entitlement intake → one purchase →
 * retry without recharge. Live report flag stays default-off.
 */

import type {
  SettleResultContext,
  x402ResourceServer,
} from "@x402/core/server";
import { describe, expect, it, vi } from "vitest";
import {
  createDisabledEntitlementClient,
  EntitlementClient,
  type EntitlementTransport,
} from "../src/entitlement-client";
import {
  DEFAULT_PRODUCT_PRICE,
  entitlementReportEnabled,
  MAINNET_PAID_MCP_SESSION_PRICE,
  NETWORK_BASE_MAINNET,
  NETWORK_BASE_SEPOLIA,
  PAID_PING_PATH,
  PAID_PRODUCT_PATH,
} from "../src/env";
import {
  attachProductEntitlementReporter,
  createEntitlementClientFromEnv,
  createSessionGrantEntitlementReporter,
  deriveSettleRequestId,
  entitlementFailReasonCode,
  extractSettleIdFromSettleResult,
  isProductSettleRequestPath,
  mcpSessionDeliverable,
  mcpSessionResourceId,
  PRODUCT_RESOURCE_ID,
  PRODUCT_RESOURCE_URL_FALLBACK,
  receiptFromSessionSettleRef,
  reportProductSettleEvidence,
  reportSessionSettleEvidence,
  resolveEntitlementClientFromEnv,
  resolveSettledRequestPath,
  serverAuthoredProductResourceUrl,
  sessionDeliverable,
  sessionResourceId,
} from "../src/entitlement-report";
import {
  findPaidRoute,
  validatePaidRoutes,
  withPaidRouteEnvOverrides,
} from "../src/paid-routes";
import { usdMoneyToAtomicUsdc } from "../src/settle-evidence";
import {
  digestPaymentPayloadMaterial,
  mapFacilitatorReceiptToSettleEvidence,
  resolveEvidenceAmount,
} from "../src/settle-evidence-mapper";
import paidRoutesJson from "../config/paid-routes.json";
import gatewayPackage from "../package.json";

/** Must match apps/x402-gateway dependency; bump only with intentional AppSec re-review. */
const PINNED_X402_HONO_VERSION = "2.33.0";

const PAY_TO = "0x01c212d62800Dcf8aF19f5E8b5b62C59096b22C6";
const PRODUCT_URL = `https://terrahash-x402.example${PAID_PRODUCT_PATH}`;
const PING_URL = `https://terrahash-x402.example${PAID_PING_PATH}`;

describe("Gate 2 entitlement report wire (F-02 offline)", () => {
  it("keeps live entitlement reporting default-off", () => {
    expect(entitlementReportEnabled({})).toBe(false);
    expect(createEntitlementClientFromEnv({}, vi.fn()).isEnabled).toBe(false);
  });

  it("enabled without intake URL still fail-closes", () => {
    const client = createEntitlementClientFromEnv(
      { X402_ENTITLEMENT_REPORT_ENABLED: "true" },
      vi.fn(),
    );
    expect(client.isEnabled).toBe(false);
  });

  it("Bugbot: disallowed intake URL fails closed (no throw / no paid 503)", () => {
    const client = createEntitlementClientFromEnv(
      {
        X402_ENTITLEMENT_REPORT_ENABLED: "true",
        X402_ENTITLEMENT_INTAKE_URL:
          "http://evil.example/v1/entitlement/cdp-settle",
        X402_ENTITLEMENT_SHARED_SECRET: "test-secret",
      },
      vi.fn(),
    );
    expect(client.isEnabled).toBe(false);
  });

  it("TA-255 / PR #47 Lead 1: non-pinned https intake fail-closes (Access not attached)", () => {
    const fetchImpl = vi.fn();
    const client = createEntitlementClientFromEnv(
      {
        X402_ENTITLEMENT_REPORT_ENABLED: "true",
        X402_ENTITLEMENT_INTAKE_URL:
          "https://evil.example/v1/entitlement/cdp-settle",
        X402_ENTITLEMENT_SHARED_SECRET: "test-secret",
        CF_ACCESS_CLIENT_ID: "access-client-id",
        CF_ACCESS_CLIENT_SECRET: "access-client-secret",
      },
      fetchImpl,
    );
    expect(client.isEnabled).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("PR #44 Lead 4: enabled without shared secret fail-closes", () => {
    const client = createEntitlementClientFromEnv(
      {
        X402_ENTITLEMENT_REPORT_ENABLED: "true",
        X402_ENTITLEMENT_INTAKE_URL:
          "https://origin.api.rynocrypto.com/v1/entitlement/cdp-settle",
      },
      vi.fn(),
    );
    expect(client.isEnabled).toBe(false);
  });

  it("TA-252: incomplete Access service token fail-closes", () => {
    const client = createEntitlementClientFromEnv(
      {
        X402_ENTITLEMENT_REPORT_ENABLED: "true",
        X402_ENTITLEMENT_INTAKE_URL:
          "https://origin.api.rynocrypto.com/v1/entitlement/cdp-settle",
        X402_ENTITLEMENT_SHARED_SECRET: "test-secret",
        CF_ACCESS_CLIENT_ID: "only-id",
      },
      vi.fn(),
    );
    expect(client.isEnabled).toBe(false);
  });

  it("enabled with https intake + secret arms client", () => {
    const client = createEntitlementClientFromEnv(
      {
        X402_ENTITLEMENT_REPORT_ENABLED: "true",
        X402_ENTITLEMENT_INTAKE_URL:
          "https://origin.api.rynocrypto.com/v1/entitlement/cdp-settle",
        X402_ENTITLEMENT_SHARED_SECRET: "test-secret",
      },
      vi.fn(),
    );
    expect(client.isEnabled).toBe(true);
  });

  it("gates product settle on server request path (not client URL)", () => {
    expect(isProductSettleRequestPath(PAID_PRODUCT_PATH)).toBe(true);
    expect(isProductSettleRequestPath(PAID_PING_PATH)).toBe(false);
    expect(isProductSettleRequestPath(PRODUCT_URL)).toBe(true);
    expect(isProductSettleRequestPath(PING_URL)).toBe(false);
  });

  it("resolves settled path from HTTP transportContext.request.path", () => {
    expect(
      resolveSettledRequestPath({
        request: { path: PAID_PRODUCT_PATH, method: "GET" },
      }),
    ).toBe(PAID_PRODUCT_PATH);
    expect(
      resolveSettledRequestPath({
        request: { path: PAID_PING_PATH, method: "GET" },
      }),
    ).toBe(PAID_PING_PATH);
    expect(resolveSettledRequestPath(undefined)).toBeNull();
  });

  it("server-authored resource URL ignores client PAYMENT-SIGNATURE url", () => {
    const forgedClientUrl = PRODUCT_URL;
    const url = serverAuthoredProductResourceUrl({
      request: {
        path: PAID_PING_PATH,
        method: "GET",
        adapter: {
          getUrl: () =>
            forgedClientUrl.replace(PAID_PRODUCT_PATH, PAID_PING_PATH),
          getPath: () => PAID_PING_PATH,
        },
      },
    });
    expect(new URL(url).pathname).toBe(PAID_PRODUCT_PATH);
    expect(serverAuthoredProductResourceUrl(undefined)).toBe(
      PRODUCT_RESOURCE_URL_FALLBACK,
    );
  });

  it("extracts settleId from extra without inventing from tx hash", () => {
    expect(
      extractSettleIdFromSettleResult({
        extra: { settleId: "settle-from-extra" },
      }),
    ).toBe("settle-from-extra");
    expect(extractSettleIdFromSettleResult({ extra: {} })).toBeNull();
  });

  it("D4: mocked confirmed product settle grants once", async () => {
    const grants = new Map<string, number>();
    const transport: EntitlementTransport = {
      async postSettleEvidence(body) {
        const paymentId = `cdp:${body.network}:settle:${body.settle_id}`;
        const count = grants.get(paymentId) ?? 0;
        if (count > 0) {
          return {
            kind: "replayed",
            payment_id: paymentId,
            reused: true,
          };
        }
        grants.set(paymentId, 1);
        return {
          kind: "granted",
          payment_id: paymentId,
          entitlement_id: "ent-gate2",
          reused: false,
          message: "one purchase",
        };
      },
    };
    const client = new EntitlementClient({ enabled: true, transport });
    const tx = `0x${"d4".repeat(32)}`;
    const first = await reportProductSettleEvidence({
      client,
      receipt: {
        success: true,
        settleId: "settle-gate2-d4",
        transaction: tx,
      },
      network: NETWORK_BASE_SEPOLIA,
      price: DEFAULT_PRODUCT_PRICE,
      payTo: PAY_TO,
      resourceUrl: PRODUCT_URL,
      resourceId: PRODUCT_RESOURCE_ID,
      requestId: "req-gate2-d4",
      deliverable: { resource: PRODUCT_RESOURCE_ID, status: "ok" },
    });
    expect(first.kind).toBe("granted");
    expect(first.payment_id).toBe(
      `cdp:${NETWORK_BASE_SEPOLIA}:settle:tx:${tx}`,
    );
    expect(grants.size).toBe(1);
  });

  it("D5: retry recovers same purchase without second grant (no recharge)", async () => {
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
          message: "idempotent replay; no recharge",
        };
      },
    };
    const client = new EntitlementClient({ enabled: true, transport });
    const tx = `0x${"d5".repeat(32)}`;
    const input = {
      client,
      receipt: {
        success: true,
        settleId: "settle-gate2-d5",
        transaction: tx,
      },
      network: NETWORK_BASE_SEPOLIA,
      price: DEFAULT_PRODUCT_PRICE,
      payTo: PAY_TO,
      resourceUrl: PRODUCT_URL,
      requestId: "req-gate2-d5",
      deliverable: { resource: PRODUCT_RESOURCE_ID, status: "ok" },
    };
    const first = await reportProductSettleEvidence(input);
    const second = await reportProductSettleEvidence(input);
    expect(first.kind).toBe("granted");
    expect(second.kind).toBe("replayed");
    expect(second.reused).toBe(true);
    expect(second.payment_id).toBe(first.payment_id);
    expect(grantCount).toBe(1);
  });

  it("D6: unknown settle queues reconcile without purchase / recharge", async () => {
    const transport: EntitlementTransport = {
      async postSettleEvidence(body) {
        expect(body.settle_status).toBe("unknown");
        return {
          kind: "reconcile",
          payment_id: null,
          reconcile_ticket_id: "ticket-gate2",
          reused: false,
          message: "unknown settle; no recharge",
        };
      },
    };
    const client = new EntitlementClient({ enabled: true, transport });
    const outcome = await reportProductSettleEvidence({
      client,
      receipt: { status: "timeout" },
      network: NETWORK_BASE_SEPOLIA,
      price: DEFAULT_PRODUCT_PRICE,
      payTo: PAY_TO,
      resourceUrl: PRODUCT_URL,
      requestId: "req-gate2-d6",
      paymentPayloadDigest: "payload-digest-gate2",
    });
    expect(outcome.kind).toBe("reconcile");
    expect(outcome.payment_id ?? null).toBeNull();
    expect(outcome.reconcile_ticket_id).toBe("ticket-gate2");
  });

  it("skips ping settles (diagnostic path is not Gate 2 product)", async () => {
    const post = vi.fn();
    const client = new EntitlementClient({
      enabled: true,
      transport: { postSettleEvidence: post },
    });
    const outcome = await reportProductSettleEvidence({
      client,
      receipt: { success: true, settleId: "settle-ping" },
      network: NETWORK_BASE_SEPOLIA,
      price: "$0.001",
      payTo: PAY_TO,
      resourceUrl: PING_URL,
      requestId: "req-ping",
    });
    expect(outcome.kind).toBe("disabled");
    expect(post).not.toHaveBeenCalled();
  });

  it("disabled client never posts even for product settle", async () => {
    const client = createDisabledEntitlementClient();
    const outcome = await reportProductSettleEvidence({
      client,
      receipt: { success: true, settleId: "settle-off" },
      network: NETWORK_BASE_SEPOLIA,
      price: DEFAULT_PRODUCT_PRICE,
      payTo: PAY_TO,
      resourceUrl: PRODUCT_URL,
      requestId: "req-off",
    });
    expect(outcome.kind).toBe("disabled");
  });

  it("TA-250: CDP success with tx and no settleId reports confirmed tx:{hash}", async () => {
    const tx = `0x${"11".repeat(32)}`;
    const transport: EntitlementTransport = {
      async postSettleEvidence(body) {
        expect(body.settle_status).toBe("confirmed");
        expect(body.settle_id).toBe(`tx:${tx}`);
        expect(body.settle_tx_hash).toBe(tx);
        return {
          kind: "granted",
          payment_id: `cdp:${body.network}:settle:${body.settle_id}`,
          entitlement_id: "ent-tx-only",
        };
      },
    };
    const client = new EntitlementClient({ enabled: true, transport });
    const outcome = await reportProductSettleEvidence({
      client,
      receipt: { success: true, transaction: tx },
      network: NETWORK_BASE_SEPOLIA,
      price: DEFAULT_PRODUCT_PRICE,
      payTo: PAY_TO,
      resourceUrl: PRODUCT_URL,
      requestId: "req-no-id",
      paymentPayloadDigest: "digest-no-id",
    });
    expect(outcome.kind).toBe("granted");
  });
});

describe("PR #44 AppSec leads 2–5 (entitlement-report)", () => {
  it("Lead 2: buyer requestId ignored; unsigned extras change digest", async () => {
    const digestA = await digestPaymentPayloadMaterial(
      JSON.stringify({
        authorization: { nonce: "0x01" },
        requestId: "same-buyer-id",
      }),
    );
    const digestB = await digestPaymentPayloadMaterial(
      JSON.stringify({
        authorization: { nonce: "0x02" },
        requestId: "same-buyer-id",
      }),
    );
    expect(digestA).not.toBe(digestB);

    expect(
      deriveSettleRequestId({
        transaction: "0xaaa",
        extra: { settleId: "sid-1" },
      }),
    ).toBe("settle-id-sid-1");
    expect(deriveSettleRequestId({ transaction: "0xBBB" })).toBe(
      "settle-tx-0xbbb",
    );
  });

  it("Lead 2: afterSettle request_id is server-derived (not buyer payload)", async () => {
    const posts: Array<{
      request_id: string;
      payment_payload_digest: string | null;
    }> = [];
    const transport: EntitlementTransport = {
      async postSettleEvidence(body) {
        posts.push({
          request_id: body.request_id,
          payment_payload_digest: body.payment_payload_digest,
        });
        return {
          kind: "granted",
          payment_id: `cdp:${body.network}:settle:${body.settle_id}`,
        };
      },
    };
    const client = new EntitlementClient({ enabled: true, transport });
    let hook: ((context: SettleResultContext) => Promise<void>) | undefined;
    const resourceServer = {
      onAfterSettle(h: (context: SettleResultContext) => Promise<void>) {
        hook = h;
        return resourceServer;
      },
    } as unknown as x402ResourceServer;

    attachProductEntitlementReporter(resourceServer, {
      client,
      network: NETWORK_BASE_SEPOLIA,
      productPrice: DEFAULT_PRODUCT_PRICE,
      payTo: PAY_TO,
    });

    const baseResult = {
      success: true as const,
      transaction: "0xauth1",
      network: NETWORK_BASE_SEPOLIA,
      extra: { settleId: "settle-a" },
    };

    await hook!({
      paymentPayload: {
        x402Version: 2,
        resource: { url: PRODUCT_URL },
        accepted: {
          scheme: "exact",
          network: NETWORK_BASE_SEPOLIA,
          asset: "USDC",
          amount: "10000",
          payTo: PAY_TO,
          maxTimeoutSeconds: 60,
          extra: {},
        },
        payload: {
          authorization: { nonce: "0x01" },
          requestId: "buyer-same-id",
        },
      },
      requirements: {
        scheme: "exact",
        network: NETWORK_BASE_SEPOLIA,
        asset: "USDC",
        amount: "10000",
        payTo: PAY_TO,
        maxTimeoutSeconds: 60,
        extra: {},
      },
      declaredExtensions: {},
      phase: "after-handler",
      transportContext: {
        request: {
          path: PAID_PRODUCT_PATH,
          method: "GET",
          adapter: { getUrl: () => PRODUCT_URL },
        },
      },
      result: baseResult,
    } as SettleResultContext);

    await hook!({
      paymentPayload: {
        x402Version: 2,
        resource: { url: PRODUCT_URL },
        accepted: {
          scheme: "exact",
          network: NETWORK_BASE_SEPOLIA,
          asset: "USDC",
          amount: "10000",
          payTo: PAY_TO,
          maxTimeoutSeconds: 60,
          extra: {},
        },
        payload: {
          authorization: { nonce: "0x02" },
          requestId: "buyer-same-id",
        },
      },
      requirements: {
        scheme: "exact",
        network: NETWORK_BASE_SEPOLIA,
        asset: "USDC",
        amount: "10000",
        payTo: PAY_TO,
        maxTimeoutSeconds: 60,
        extra: {},
      },
      declaredExtensions: {},
      phase: "after-handler",
      transportContext: {
        request: {
          path: PAID_PRODUCT_PATH,
          method: "GET",
          adapter: { getUrl: () => PRODUCT_URL },
        },
      },
      result: {
        ...baseResult,
        transaction: "0xauth2",
        extra: { settleId: "settle-b" },
      },
    } as SettleResultContext);

    expect(posts).toHaveLength(2);
    expect(posts[0]?.request_id).toBe("settle-id-settle-a");
    expect(posts[1]?.request_id).toBe("settle-id-settle-b");
    expect(posts[0]?.request_id).not.toBe("buyer-same-id");
    expect(posts[0]?.payment_payload_digest).not.toBe(
      posts[1]?.payment_payload_digest,
    );
  });

  it("Lead 3: facilitator omits amount → configured product price atomic", () => {
    const amount = resolveEvidenceAmount({}, DEFAULT_PRODUCT_PRICE);
    expect(amount).toBe(usdMoneyToAtomicUsdc(DEFAULT_PRODUCT_PRICE));
    const wire = mapFacilitatorReceiptToSettleEvidence({
      receipt: { success: true, settleId: "settle-no-amt" },
      network: NETWORK_BASE_SEPOLIA,
      price: DEFAULT_PRODUCT_PRICE,
      payTo: PAY_TO,
      resourceUrl: PRODUCT_URL,
      resourceId: PRODUCT_RESOURCE_ID,
      requestId: "req-no-amt",
    });
    expect(wire.amount).toBe(usdMoneyToAtomicUsdc(DEFAULT_PRODUCT_PRICE));
  });

  it("Lead 5: receipt payTo preferred over config (mapper not defeated)", () => {
    const mismatched = "0x00000000000000000000000000000000000000bb";
    const wire = mapFacilitatorReceiptToSettleEvidence({
      receipt: {
        success: true,
        settleId: "settle-payee",
        payTo: mismatched,
      },
      network: NETWORK_BASE_SEPOLIA,
      price: DEFAULT_PRODUCT_PRICE,
      payTo: PAY_TO,
      resourceUrl: PRODUCT_URL,
      resourceId: PRODUCT_RESOURCE_ID,
      requestId: "req-payee",
    });
    expect(wire.pay_to.toLowerCase()).toBe(mismatched.toLowerCase());
  });

  it("PR #46 Lead 2: afterSettle always posts deliverable status ok", async () => {
    const posts: Array<{
      settle_status: string;
      deliverable: Record<string, unknown> | null | undefined;
    }> = [];
    const transport: EntitlementTransport = {
      async postSettleEvidence(body, options) {
        posts.push({
          settle_status: body.settle_status,
          deliverable: options?.deliverable as
            Record<string, unknown> | null | undefined,
        });
        return { kind: "granted", payment_id: "ok" };
      },
    };
    const client = new EntitlementClient({ enabled: true, transport });
    let hook: ((context: SettleResultContext) => Promise<void>) | undefined;
    const resourceServer = {
      onAfterSettle(h: (context: SettleResultContext) => Promise<void>) {
        hook = h;
        return resourceServer;
      },
    } as unknown as x402ResourceServer;

    attachProductEntitlementReporter(resourceServer, {
      client,
      network: NETWORK_BASE_SEPOLIA,
      productPrice: DEFAULT_PRODUCT_PRICE,
      payTo: PAY_TO,
    });

    const tx = `0x${"46".repeat(32)}`;
    await hook!({
      paymentPayload: {
        x402Version: 2,
        accepted: {
          scheme: "exact",
          network: NETWORK_BASE_SEPOLIA,
          asset: "USDC",
          amount: "10000",
          payTo: PAY_TO,
          maxTimeoutSeconds: 60,
          extra: {},
        },
        payload: {},
      },
      requirements: {
        scheme: "exact",
        network: NETWORK_BASE_SEPOLIA,
        asset: "USDC",
        amount: "10000",
        payTo: PAY_TO,
        maxTimeoutSeconds: 60,
        extra: {},
      },
      declaredExtensions: {},
      phase: "after-handler",
      transportContext: {
        request: {
          path: PAID_PRODUCT_PATH,
          method: "GET",
          adapter: { getUrl: () => PRODUCT_URL },
        },
      },
      result: {
        success: true,
        transaction: tx,
        network: NETWORK_BASE_SEPOLIA,
      },
    } as SettleResultContext);

    expect(posts).toHaveLength(1);
    expect(posts[0]?.settle_status).toBe("confirmed");
    expect(posts[0]?.deliverable).toEqual({
      resource: PRODUCT_RESOURCE_ID,
      status: "ok",
    });
  });

  it("PR #46 Lead 2: pin @x402/hono settle-after-handler (≥400 cancels)", () => {
    // Version pin only (no node: builtins — Worker tsconfig has no @types/node).
    // Behavioral ≥400 cancel coverage lives in product-delivery.test.ts.
    expect(gatewayPackage.dependencies["@x402/hono"]).toBe(
      PINNED_X402_HONO_VERSION,
    );
  });

  it("Lead 5: afterSettle omits config payTo from receipt (fallback still works)", async () => {
    const posts: Array<{ pay_to: string }> = [];
    const transport: EntitlementTransport = {
      async postSettleEvidence(body) {
        posts.push({ pay_to: body.pay_to });
        return { kind: "granted", payment_id: "ok" };
      },
    };
    const client = new EntitlementClient({ enabled: true, transport });
    let hook: ((context: SettleResultContext) => Promise<void>) | undefined;
    const resourceServer = {
      onAfterSettle(h: (context: SettleResultContext) => Promise<void>) {
        hook = h;
        return resourceServer;
      },
    } as unknown as x402ResourceServer;

    attachProductEntitlementReporter(resourceServer, {
      client,
      network: NETWORK_BASE_SEPOLIA,
      productPrice: DEFAULT_PRODUCT_PRICE,
      payTo: PAY_TO,
    });

    await hook!({
      paymentPayload: {
        x402Version: 2,
        accepted: {
          scheme: "exact",
          network: NETWORK_BASE_SEPOLIA,
          asset: "USDC",
          amount: "10000",
          payTo: PAY_TO,
          maxTimeoutSeconds: 60,
          extra: {},
        },
        payload: {},
      },
      requirements: {
        scheme: "exact",
        network: NETWORK_BASE_SEPOLIA,
        asset: "USDC",
        amount: "10000",
        payTo: PAY_TO,
        maxTimeoutSeconds: 60,
        extra: {},
      },
      declaredExtensions: {},
      phase: "after-handler",
      transportContext: {
        request: {
          path: PAID_PRODUCT_PATH,
          method: "GET",
          adapter: { getUrl: () => PRODUCT_URL },
        },
      },
      result: {
        success: true,
        transaction: "0xpayee",
        network: NETWORK_BASE_SEPOLIA,
        extra: { settleId: "settle-payee-fb" },
      },
    } as SettleResultContext);

    expect(posts).toHaveLength(1);
    expect(posts[0]?.pay_to).toBe(PAY_TO);
  });
});

describe("Gate 2 MCP session entitlement report", () => {
  const MCP_URL = "https://terrahash-x402.example/v1/paid/mcp/btc-insights";
  const TX = `0x${"22".repeat(32)}`;

  it("maps rejected expectation mismatches to Worker-authored reason codes", () => {
    expect(
      entitlementFailReasonCode(
        "rejected",
        "settle evidence does not match configured expectation: network,amount,pay_to",
      ),
    ).toBe("rejected_expectation_mismatch_amount_network_pay_to");
    expect(
      entitlementFailReasonCode(
        "rejected",
        "settle evidence does not match configured expectation: network, amount, pay_to",
      ),
    ).toBe("rejected_expectation_mismatch_amount_network_pay_to");
    expect(entitlementFailReasonCode("rejected", "nope")).toBe("rejected");
  });

  it("maps kind-scoped session resource id + deliverable", () => {
    expect(sessionResourceId("mcp", "btc-insights")).toBe(
      "mcp.session.btc-insights",
    );
    expect(sessionResourceId("agent", "dummy-fixture")).toBe(
      "agent.session.dummy-fixture",
    );
    expect(mcpSessionResourceId("btc-insights")).toBe(
      "mcp.session.btc-insights",
    );
    expect(sessionDeliverable({ slug: "btc-insights", kind: "mcp" })).toEqual({
      resource: "mcp.session.btc-insights",
      kind: "mcp",
      slug: "btc-insights",
      status: "ok",
      session: false,
    });
    expect(
      mcpSessionDeliverable({ slug: "btc-insights", kind: "mcp" }),
    ).toEqual(sessionDeliverable({ slug: "btc-insights", kind: "mcp" }));
    expect(
      sessionDeliverable({ slug: "dummy-fixture", kind: "agent" }),
    ).toEqual({
      resource: "agent.session.dummy-fixture",
      kind: "agent",
      slug: "dummy-fixture",
      status: "ok",
      session: false,
    });
  });

  it("parses tx:{hash} settle_ref and rejects malformed", () => {
    expect(receiptFromSessionSettleRef(`tx:${TX}`)?.transaction).toBe(TX);
    expect(receiptFromSessionSettleRef("tx:0xdead")).toBeNull();
    expect(receiptFromSessionSettleRef("settle-xyz")).toBeNull();
  });

  it("reports confirmed MCP session settle with TA-250 tx:{hash}", async () => {
    const transport: EntitlementTransport = {
      async postSettleEvidence(body, options) {
        expect(body.settle_status).toBe("confirmed");
        expect(body.settle_id).toBe(`tx:${TX}`);
        expect(body.resource_id).toBe("mcp.session.btc-insights");
        expect(body.resource_url).toBe(MCP_URL);
        expect(options?.deliverable).toMatchObject({
          resource: "mcp.session.btc-insights",
          kind: "mcp",
          session: false,
        });
        return {
          kind: "granted",
          payment_id: `cdp:${body.network}:settle:${body.settle_id}`,
          entitlement_id: "ent-mcp-1",
          reused: false,
        };
      },
    };
    const client = new EntitlementClient({ enabled: true, transport });
    const outcome = await reportSessionSettleEvidence({
      client,
      settleRef: `tx:${TX}`,
      network: NETWORK_BASE_SEPOLIA,
      price: DEFAULT_PRODUCT_PRICE,
      payTo: PAY_TO,
      resourceUrl: MCP_URL,
      slug: "btc-insights",
      kind: "mcp",
      requestId: "req-mcp-1",
    });
    expect(outcome.kind).toBe("granted");
    expect(outcome.reused).toBe(false);
  });

  it("ENG-101: entitlement report amount matches per-call 402 quote price (5000)", async () => {
    // Same sources the Worker uses for unpaid 402 Exact on paid MCP:
    // checked-in paid-routes row + mainnet overlay MAINNET_PAID_MCP_SESSION_PRICE.
    const table = validatePaidRoutes(paidRoutesJson);
    expect(table.ok).toBe(true);
    if (!table.ok) {
      return;
    }
    const quoteRow = findPaidRoute(
      withPaidRouteEnvOverrides(table.rows, {
        enableBtcInsights: true,
        network: NETWORK_BASE_MAINNET,
        sessionPrice: MAINNET_PAID_MCP_SESSION_PRICE,
      }),
      "mcp",
      "btc-insights",
    );
    expect(quoteRow?.price).toBe(MAINNET_PAID_MCP_SESSION_PRICE);
    expect(MAINNET_PAID_MCP_SESSION_PRICE).toBe("$0.005");
    const quoteAtomic = usdMoneyToAtomicUsdc(quoteRow!.price);
    expect(quoteAtomic).toBe("5000");
    // Product Exact stays distinct — must not leak into paid MCP evidence.
    expect(usdMoneyToAtomicUsdc(DEFAULT_PRODUCT_PRICE)).toBe("10000");
    expect(quoteAtomic).not.toBe(usdMoneyToAtomicUsdc(DEFAULT_PRODUCT_PRICE));

    const posted: Array<{ amount: string; priceSource: string }> = [];
    const transport: EntitlementTransport = {
      async postSettleEvidence(body) {
        posted.push({ amount: body.amount, priceSource: quoteRow!.price });
        return {
          kind: "granted",
          payment_id: `cdp:${body.network}:settle:${body.settle_id}`,
          entitlement_id: "ent-per-call-amount",
          reused: false,
        };
      },
    };
    const client = new EntitlementClient({ enabled: true, transport });

    // receiptFromSessionSettleRef omits amount → mapper uses configured price
    // (row.price / MAINNET_PAID_MCP_SESSION_PRICE), same as the 402 quote.
    const reported = await reportSessionSettleEvidence({
      client,
      settleRef: `tx:${TX}`,
      network: NETWORK_BASE_MAINNET,
      price: quoteRow!.price,
      payTo: PAY_TO,
      resourceUrl: MCP_URL,
      slug: "btc-insights",
      kind: "mcp",
      requestId: "req-eng-101-amount",
    });
    expect(reported.kind).toBe("granted");

    const hook = createSessionGrantEntitlementReporter({
      client,
      reportExpected: true,
      network: NETWORK_BASE_MAINNET,
      payTo: PAY_TO,
      resourceUrlFor: () => MCP_URL,
    });
    expect(
      await hook({
        settleRef: `tx:${TX}`,
        payer: `eip155:8453:0xabc`,
        slug: "btc-insights",
        kind: "mcp",
        price: quoteRow!.price,
        jti: "jti-eng-101-amount",
      }),
    ).toEqual({ ok: true });

    expect(posted).toHaveLength(2);
    for (const entry of posted) {
      expect(entry.amount).toBe("5000");
      expect(entry.amount).toBe(quoteAtomic);
      expect(entry.amount).not.toBe("10000");
    }
  });

  it("onGrantCreated skips when reporter disabled; fail-closes on transport error", async () => {
    const disabledHook = createSessionGrantEntitlementReporter({
      client: createDisabledEntitlementClient(),
      reportExpected: false,
      network: NETWORK_BASE_SEPOLIA,
      payTo: PAY_TO,
      resourceUrlFor: () => MCP_URL,
    });
    expect(
      await disabledHook({
        settleRef: `tx:${TX}`,
        payer: `eip155:84532:0xabc`,
        slug: "btc-insights",
        kind: "mcp",
        price: DEFAULT_PRODUCT_PRICE,
        jti: "jti-1",
      }),
    ).toEqual({ ok: true });

    const misconfigured = createSessionGrantEntitlementReporter({
      client: createDisabledEntitlementClient(),
      reportExpected: true,
      network: NETWORK_BASE_SEPOLIA,
      payTo: PAY_TO,
      resourceUrlFor: () => MCP_URL,
    });
    expect(
      await misconfigured({
        settleRef: `tx:${TX}`,
        payer: `eip155:84532:0xabc`,
        slug: "btc-insights",
        kind: "mcp",
        price: DEFAULT_PRODUCT_PRICE,
        jti: "jti-misconfig",
      }),
    ).toEqual({
      ok: false,
      reason: "entitlement_reporter_misconfigured",
    });

    const failing = createSessionGrantEntitlementReporter({
      client: new EntitlementClient({
        enabled: true,
        transport: {
          async postSettleEvidence() {
            return { kind: "transport_error", message: "down" };
          },
        },
      }),
      reportExpected: true,
      network: NETWORK_BASE_SEPOLIA,
      payTo: PAY_TO,
      resourceUrlFor: () => MCP_URL,
    });
    const failed = await failing({
      settleRef: `tx:${TX}`,
      payer: `eip155:84532:0xabc`,
      slug: "btc-insights",
      kind: "mcp",
      price: DEFAULT_PRODUCT_PRICE,
      jti: "jti-2",
    });
    expect(failed.ok).toBe(false);
    // Worker-authored reason only — never raw transport message text.
    expect(failed.reason).toBe("transport_error");

    const httpFailing = createSessionGrantEntitlementReporter({
      client: new EntitlementClient({
        enabled: true,
        transport: {
          async postSettleEvidence() {
            return {
              kind: "transport_error",
              message: "entitlement intake HTTP 503",
            };
          },
        },
      }),
      reportExpected: true,
      network: NETWORK_BASE_SEPOLIA,
      payTo: PAY_TO,
      resourceUrlFor: () => MCP_URL,
    });
    expect(
      await httpFailing({
        settleRef: `tx:${TX}`,
        payer: `eip155:84532:0xabc`,
        slug: "btc-insights",
        kind: "mcp",
        price: DEFAULT_PRODUCT_PRICE,
        jti: "jti-http",
      }),
    ).toEqual({ ok: false, reason: "entitlement_intake_http_503" });

    // Rejected stays rejected even if remote message looks like HTTP status.
    const rejectedHttpish = createSessionGrantEntitlementReporter({
      client: new EntitlementClient({
        enabled: true,
        transport: {
          async postSettleEvidence() {
            return {
              kind: "rejected",
              message: "entitlement intake HTTP 503",
            };
          },
        },
      }),
      reportExpected: true,
      network: NETWORK_BASE_SEPOLIA,
      payTo: PAY_TO,
      resourceUrlFor: () => MCP_URL,
    });
    expect(
      await rejectedHttpish({
        settleRef: `tx:${TX}`,
        payer: `eip155:84532:0xabc`,
        slug: "btc-insights",
        kind: "mcp",
        price: DEFAULT_PRODUCT_PRICE,
        jti: "jti-rejected-httpish",
      }),
    ).toEqual({ ok: false, reason: "rejected" });

    const badRef = createSessionGrantEntitlementReporter({
      client: new EntitlementClient({
        enabled: true,
        transport: {
          async postSettleEvidence() {
            return { kind: "granted" };
          },
        },
      }),
      reportExpected: true,
      network: NETWORK_BASE_SEPOLIA,
      payTo: PAY_TO,
      resourceUrlFor: () => MCP_URL,
    });
    const rejected = await badRef({
      settleRef: "not-a-tx",
      payer: `eip155:84532:0xabc`,
      slug: "btc-insights",
      kind: "mcp",
      price: DEFAULT_PRODUCT_PRICE,
      jti: "jti-3",
    });
    expect(rejected.ok).toBe(false);
  });

  it("resolveEntitlementClientFromEnv distinguishes disable vs misconfig", () => {
    expect(resolveEntitlementClientFromEnv({}, vi.fn()).kind).toBe("disabled");
    expect(
      resolveEntitlementClientFromEnv(
        { X402_ENTITLEMENT_REPORT_ENABLED: "true" },
        vi.fn(),
      ).kind,
    ).toBe("misconfigured");
    expect(
      resolveEntitlementClientFromEnv(
        {
          X402_ENTITLEMENT_REPORT_ENABLED: "true",
          X402_ENTITLEMENT_INTAKE_URL:
            "https://origin.api.rynocrypto.com/v1/entitlement/cdp-settle",
          X402_ENTITLEMENT_SHARED_SECRET: "test-hmac-secret",
        },
        vi.fn(),
      ).kind,
    ).toBe("ready");
  });

  it("reports agent session entitlements under agent.session.*", async () => {
    const agentUrl =
      "https://terrahash-x402.example/v1/paid/agent/dummy-fixture";
    const transport: EntitlementTransport = {
      async postSettleEvidence(body, options) {
        expect(body.resource_id).toBe("agent.session.dummy-fixture");
        expect(options?.deliverable).toMatchObject({
          resource: "agent.session.dummy-fixture",
          kind: "agent",
        });
        return { kind: "granted", reused: false };
      },
    };
    const outcome = await reportSessionSettleEvidence({
      client: new EntitlementClient({ enabled: true, transport }),
      settleRef: `tx:${TX}`,
      network: NETWORK_BASE_SEPOLIA,
      price: DEFAULT_PRODUCT_PRICE,
      payTo: PAY_TO,
      resourceUrl: agentUrl,
      slug: "dummy-fixture",
      kind: "agent",
      requestId: "req-agent-1",
    });
    expect(outcome.kind).toBe("granted");
  });
});
