import { describe, expect, it } from "vitest";
import {
  buildPaidRoutes,
  productDeliveryHttpBody,
  productFailClosedResponse,
} from "../src/cdp";
import {
  cancelsSettlement,
  DEFAULT_FRESHNESS_LIMIT_SECONDS,
  evaluateOverviewDelivery,
  PUBLIC_STALE_MESSAGE,
  PUBLIC_UNAVAILABLE_MESSAGE,
  resolveProductDelivery,
  toProductDeliveryResult,
} from "../src/product-delivery";
import { DEFAULT_PRODUCT_PRICE, NETWORK_BASE_SEPOLIA } from "../src/env";
import { buildProductCancelSettleHarness } from "./product-cancel-settle-harness";

const harnessConfig = {
  apiKeyId: "organizations/test/apiKeys/test-key-id",
  apiKeySecret:
    "z3s4WbEXpCRXRDuPhKCAiFUM0WuH7yo8e2f6dLg7glbWWIeJQfMAjjeCYRear2OXeaP7QPivg2De/9g6tm1axw==",
  facilitatorEndpoint: "https://api.cdp.coinbase.com/platform/v2/x402",
  payToAddress: "0x00000000000000000000000000000000000000aA" as `0x${string}`,
  network: NETWORK_BASE_SEPOLIA,
  price: "$0.01",
  productPrice: DEFAULT_PRODUCT_PRICE,
  productEnabled: false,
  productDeliveryReady: false,
};

const CDP_SUPPORTED = {
  kinds: [
    {
      x402Version: 2,
      scheme: "exact",
      network: "eip155:84532",
    },
  ],
  extensions: [] as string[],
  signers: {} as Record<string, string[]>,
};

function encodePaymentSignature(payload: unknown): string {
  return btoa(JSON.stringify(payload));
}

function decodePaymentRequired(header: string | null): Record<string, unknown> {
  expect(header).toBeTruthy();
  return JSON.parse(atob(header as string)) as Record<string, unknown>;
}

describe("Option B product delivery (D2 fail-closed)", () => {
  it("defaults to unavailable with ≥400 cancel-settle semantics", () => {
    const result = resolveProductDelivery();
    expect(result.ok).toBe(false);
    expect(result.status).toBeGreaterThanOrEqual(400);
    expect(cancelsSettlement(result)).toBe(true);
    if (!result.ok) {
      expect(result.error).toBe("upstream_unavailable");
      expect(result.resource).toBe("btc.network_overview");
      expect(result.message).toBe(PUBLIC_UNAVAILABLE_MESSAGE);
    }
  });

  it("returns ≥400 for stale snapshots before settle", () => {
    const freshness = evaluateOverviewDelivery({
      mode: "stale",
      ageSeconds: DEFAULT_FRESHNESS_LIMIT_SECONDS + 60,
    });
    expect(freshness.kind).toBe("stale");
    const result = toProductDeliveryResult(freshness);
    expect(result.ok).toBe(false);
    expect(result.status).toBeGreaterThanOrEqual(400);
    expect(cancelsSettlement(result)).toBe(true);
    if (!result.ok) {
      expect(result.error).toBe("upstream_stale");
      expect(result.message).toBe(PUBLIC_STALE_MESSAGE);
    }
    const body = productDeliveryHttpBody(result);
    expect(body).not.toHaveProperty("hashrate_eh_s");
    expect(body).not.toHaveProperty("detail");
    expect(body.error).toBe("upstream_stale");
    expect(body.message).toBe(PUBLIC_STALE_MESSAGE);
  });

  it("treats mode fresh with over-age snapshot as stale (TA-225 Lead 1)", () => {
    const result = resolveProductDelivery({
      mode: "fresh",
      ageSeconds: 10_000,
      freshnessLimitSeconds: 300,
    });
    expect(result.ok).toBe(false);
    expect(result.status).toBe(503);
    expect(cancelsSettlement(result)).toBe(true);
    if (!result.ok) {
      expect(result.error).toBe("upstream_stale");
      expect(result.message).toBe(PUBLIC_STALE_MESSAGE);
      expect(result.detail).toMatch(/10000|300/);
    }
  });

  it("keeps internal unavailable reasons out of public JSON (TA-225 Lead 2)", async () => {
    const leak = "connect ECONNREFUSED 10.0.0.5:8443";
    const response = productFailClosedResponse("req-ta225", {
      mode: "unavailable",
      reason: leak,
    });
    expect(response.status).toBeGreaterThanOrEqual(400);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.error).toBe("upstream_unavailable");
    expect(body.message).toBe(PUBLIC_UNAVAILABLE_MESSAGE);
    expect(JSON.stringify(body)).not.toContain(leak);
    expect(JSON.stringify(body)).not.toContain("10.0.0.5");
    expect(body).not.toHaveProperty("detail");

    const result = resolveProductDelivery({
      mode: "unavailable",
      reason: leak,
    });
    if (!result.ok) {
      expect(result.detail).toBe(leak);
    }
    expect(JSON.stringify(productDeliveryHttpBody(result))).not.toContain(leak);
  });

  it("fresh Option B envelope omits HI-derived fields", () => {
    const result = resolveProductDelivery({ mode: "fresh" });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.body.data).not.toHaveProperty("hashrate_eh_s");
      expect(result.body.provenance.source).toBe("public-chain");
      expect(result.body.provenance).toHaveProperty("source_timestamp");
      expect(result.body.provenance).toHaveProperty("freshness_limit_seconds");
      expect(result.body.data.block_height).toEqual({
        value: 0,
        unit: "blocks",
      });
    }
  });

  it("keeps product out of live settle-registered routes", () => {
    const routes = buildPaidRoutes(harnessConfig);
    expect(Object.keys(routes)).toEqual(["GET /v1/paid/ping"]);
    expect(routes).not.toHaveProperty("GET /v1/paid/insights/network-overview");
  });
});

describe("D2 cancel-settle harness (mocked facilitator)", () => {
  it("cancels settle when stale handler returns ≥400 after verify", async () => {
    const originalFetch = globalThis.fetch;
    let verifyCalls = 0;
    let settleCalls = 0;

    globalThis.fetch = (async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.includes("/platform/v2/x402/supported")) {
        return Response.json(CDP_SUPPORTED);
      }
      if (url.includes("/platform/v2/x402/verify")) {
        verifyCalls += 1;
        return Response.json({ isValid: true });
      }
      if (url.includes("/platform/v2/x402/settle")) {
        settleCalls += 1;
        return Response.json({
          success: true,
          transaction: "0xdead",
          network: "eip155:84532",
        });
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    try {
      const { app, resourceServer } = buildProductCancelSettleHarness({
        config: harnessConfig,
        deliveryStub: { mode: "stale", ageSeconds: 9999 },
      });
      await resourceServer.initialize();

      const challenge = await app.request(
        "https://worker.test/v1/paid/insights/network-overview",
      );
      expect(challenge.status).toBe(402);
      const paymentRequired =
        challenge.headers.get("PAYMENT-REQUIRED") ||
        challenge.headers.get("payment-required");
      const decoded = decodePaymentRequired(paymentRequired);
      const accepts = decoded.accepts as Array<Record<string, unknown>>;
      expect(Array.isArray(accepts) && accepts.length > 0).toBe(true);
      const accepted = accepts[0];
      expect(accepted.network).toBe("eip155:84532");

      const paymentPayload = {
        x402Version: 2,
        resource: decoded.resource,
        accepted,
        payload: {
          signature: "0x",
          authorization: {
            from: "0x0000000000000000000000000000000000000001",
            to: harnessConfig.payToAddress,
            value: accepted.amount,
            validAfter: "0",
            validBefore: "9999999999",
            nonce: "0x01",
          },
        },
      };

      const paid = await app.request(
        "https://worker.test/v1/paid/insights/network-overview",
        {
          headers: {
            "PAYMENT-SIGNATURE": encodePaymentSignature(paymentPayload),
          },
        },
      );

      expect(paid.status).toBeGreaterThanOrEqual(400);
      const body = (await paid.json()) as Record<string, unknown>;
      expect(body.error).toBe("upstream_stale");
      expect(body.message).toBe(PUBLIC_STALE_MESSAGE);
      expect(body.resource).toBe("btc.network_overview");
      expect(verifyCalls).toBeGreaterThanOrEqual(1);
      expect(settleCalls).toBe(0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("cancels settle for over-age mode=fresh after verify (Lead 1)", async () => {
    const originalFetch = globalThis.fetch;
    let settleCalls = 0;

    globalThis.fetch = (async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.includes("/platform/v2/x402/supported")) {
        return Response.json(CDP_SUPPORTED);
      }
      if (url.includes("/platform/v2/x402/verify")) {
        return Response.json({ isValid: true });
      }
      if (url.includes("/platform/v2/x402/settle")) {
        settleCalls += 1;
        return new Response("settle must not run", { status: 500 });
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    try {
      const { app, resourceServer } = buildProductCancelSettleHarness({
        config: harnessConfig,
        deliveryStub: {
          mode: "fresh",
          ageSeconds: 10_000,
          freshnessLimitSeconds: 300,
        },
      });
      await resourceServer.initialize();

      const challenge = await app.request(
        "https://worker.test/v1/paid/insights/network-overview",
      );
      const paymentRequired =
        challenge.headers.get("PAYMENT-REQUIRED") ||
        challenge.headers.get("payment-required");
      const decoded = decodePaymentRequired(paymentRequired);
      const accepts = decoded.accepts as Array<Record<string, unknown>>;
      const accepted = accepts[0];

      const paid = await app.request(
        "https://worker.test/v1/paid/insights/network-overview",
        {
          headers: {
            "PAYMENT-SIGNATURE": encodePaymentSignature({
              x402Version: 2,
              resource: decoded.resource,
              accepted,
              payload: { signature: "0x" },
            }),
          },
        },
      );

      expect(paid.status).toBeGreaterThanOrEqual(400);
      const body = (await paid.json()) as Record<string, unknown>;
      expect(body.error).toBe("upstream_stale");
      expect(body.message).toBe(PUBLIC_STALE_MESSAGE);
      expect(settleCalls).toBe(0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("cancels settle when unavailable stub returns ≥400 after verify", async () => {
    const originalFetch = globalThis.fetch;
    let settleCalls = 0;

    globalThis.fetch = (async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.includes("/platform/v2/x402/supported")) {
        return Response.json(CDP_SUPPORTED);
      }
      if (url.includes("/platform/v2/x402/verify")) {
        return Response.json({ isValid: true });
      }
      if (url.includes("/platform/v2/x402/settle")) {
        settleCalls += 1;
        return new Response("settle must not run", { status: 500 });
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    try {
      const { app, resourceServer } = buildProductCancelSettleHarness({
        config: harnessConfig,
        deliveryStub: { mode: "unavailable" },
      });
      await resourceServer.initialize();

      const challenge = await app.request(
        "https://worker.test/v1/paid/insights/network-overview",
      );
      const paymentRequired =
        challenge.headers.get("PAYMENT-REQUIRED") ||
        challenge.headers.get("payment-required");
      const decoded = decodePaymentRequired(paymentRequired);
      const accepts = decoded.accepts as Array<Record<string, unknown>>;
      const accepted = accepts[0];

      const paid = await app.request(
        "https://worker.test/v1/paid/insights/network-overview",
        {
          headers: {
            "PAYMENT-SIGNATURE": encodePaymentSignature({
              x402Version: 2,
              resource: decoded.resource,
              accepted,
              payload: { signature: "0x" },
            }),
          },
        },
      );

      expect(paid.status).toBeGreaterThanOrEqual(400);
      const body = (await paid.json()) as Record<string, unknown>;
      expect(body.error).toBe("upstream_unavailable");
      expect(body.message).toBe(PUBLIC_UNAVAILABLE_MESSAGE);
      expect(settleCalls).toBe(0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
