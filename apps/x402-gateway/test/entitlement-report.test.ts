/**
 * F-02 / Gate 2 offline: mocked settle → entitlement intake → one purchase →
 * retry without recharge. Live report flag stays default-off.
 */

import { describe, expect, it, vi } from "vitest";
import {
  createDisabledEntitlementClient,
  EntitlementClient,
  type EntitlementTransport,
} from "../src/entitlement-client";
import {
  DEFAULT_PRODUCT_PRICE,
  entitlementReportEnabled,
  NETWORK_BASE_SEPOLIA,
  PAID_PING_PATH,
  PAID_PRODUCT_PATH,
} from "../src/env";
import {
  createEntitlementClientFromEnv,
  extractSettleIdFromSettleResult,
  isProductSettleRequestPath,
  PRODUCT_RESOURCE_ID,
  PRODUCT_RESOURCE_URL_FALLBACK,
  reportProductSettleEvidence,
  resolveSettledRequestPath,
  serverAuthoredProductResourceUrl,
} from "../src/entitlement-report";

const PAY_TO = "0x52d046b281e630aA20f89E7e82d9B1F5cBc0CaC4";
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
      },
      vi.fn(),
    );
    expect(client.isEnabled).toBe(false);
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
    const first = await reportProductSettleEvidence({
      client,
      receipt: {
        success: true,
        settleId: "settle-gate2-d4",
        transaction: "0xdeadbeef",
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
      `cdp:${NETWORK_BASE_SEPOLIA}:settle:settle-gate2-d4`,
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
    const input = {
      client,
      receipt: {
        success: true,
        settleId: "settle-gate2-d5",
        transaction: "0xretry",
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

  it("CDP success without settleId downgrades to unknown (no invented id)", async () => {
    const transport: EntitlementTransport = {
      async postSettleEvidence(body) {
        expect(body.settle_status).toBe("unknown");
        expect(body.settle_id).toBeNull();
        return {
          kind: "reconcile",
          payment_id: null,
          reconcile_ticket_id: "no-settle-id",
        };
      },
    };
    const client = new EntitlementClient({ enabled: true, transport });
    const outcome = await reportProductSettleEvidence({
      client,
      receipt: { success: true, transaction: "0xonlytx" },
      network: NETWORK_BASE_SEPOLIA,
      price: DEFAULT_PRODUCT_PRICE,
      payTo: PAY_TO,
      resourceUrl: PRODUCT_URL,
      requestId: "req-no-id",
      paymentPayloadDigest: "digest-no-id",
    });
    expect(outcome.kind).toBe("reconcile");
  });
});
