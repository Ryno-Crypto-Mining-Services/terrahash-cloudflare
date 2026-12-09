import { describe, expect, it } from "vitest";
import {
  buildPaidRoutes,
  productDeliveryHttpBody,
  productFailClosedResponse,
  productSettleRegistrationOpen,
} from "../src/cdp";
import { assertNoHiFields } from "../src/option-b-contract";
import { PAID_NETWORK_OVERVIEW_FIXTURE } from "../src/option-b-fixtures";
import {
  cancelsSettlement,
  DEFAULT_FRESHNESS_LIMIT_SECONDS,
  evaluateOverviewDelivery,
  PUBLIC_STALE_MESSAGE,
  PUBLIC_UNAVAILABLE_MESSAGE,
  resolveProductDelivery,
  toProductDeliveryResult,
} from "../src/product-delivery";
import {
  DEFAULT_PRODUCT_PRICE,
  NETWORK_BASE_MAINNET,
  NETWORK_BASE_SEPOLIA,
} from "../src/env";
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

  it("TA-235: static fixture stamps stay authored and never pass as fresh", () => {
    // Vendored fixture is dated 2026-11-18; against 2026-11-20 it must fail
    // closed — production no longer has a helper that relabels stamps.
    expect(PAID_NETWORK_OVERVIEW_FIXTURE.provenance.source_timestamp).toBe(
      "2026-11-18T12:00:00.000Z",
    );
    expect(PAID_NETWORK_OVERVIEW_FIXTURE.provenance.observed_at).toBe(
      "2026-11-18T12:00:05.000Z",
    );
    const result = resolveProductDelivery({
      mode: "fresh",
      envelope: PAID_NETWORK_OVERVIEW_FIXTURE,
      observedAt: new Date("2026-11-20T20:00:00.000Z"),
    });
    expect(result.ok).toBe(false);
    expect(result.status).toBe(503);
    expect(cancelsSettlement(result)).toBe(true);
    if (!result.ok) {
      expect(result.error).toBe("upstream_stale");
      expect(result.message).toBe(PUBLIC_STALE_MESSAGE);
    }
  });

  it("Lead 1: ancient source_timestamp on fresh envelope cancels settle (TA-228)", () => {
    const ancient = {
      ...PAID_NETWORK_OVERVIEW_FIXTURE,
      provenance: {
        ...PAID_NETWORK_OVERVIEW_FIXTURE.provenance,
        source_timestamp: "2020-01-01T00:00:00.000Z",
        observed_at: "2020-01-01T00:00:05.000Z",
      },
    };
    const result = resolveProductDelivery({
      mode: "fresh",
      envelope: ancient,
      observedAt: new Date("2026-11-20T20:00:00.000Z"),
    });
    expect(result.ok).toBe(false);
    expect(cancelsSettlement(result)).toBe(true);
    if (!result.ok) {
      expect(result.error).toBe("upstream_stale");
      expect(result.message).toBe(PUBLIC_STALE_MESSAGE);
    }
  });

  it("Lead 1: static fixture stamps fail closed against wall clock (TA-228)", () => {
    // Vendored fixture is dated 2026-11-18; against 2026-11-20 it is stale.
    const result = resolveProductDelivery({
      mode: "fresh",
      envelope: PAID_NETWORK_OVERVIEW_FIXTURE,
      observedAt: new Date("2026-11-20T20:00:00.000Z"),
    });
    expect(result.ok).toBe(false);
    expect(cancelsSettlement(result)).toBe(true);
    if (!result.ok) {
      expect(result.error).toBe("upstream_stale");
    }
  });

  it("observation mode rebuilds a fresh Option B envelope", () => {
    const sourceTs = new Date("2026-11-20T18:00:00.000Z");
    const observed = new Date("2026-11-20T18:00:03.000Z");
    const result = resolveProductDelivery({
      mode: "observation",
      observation: {
        blockHeight: 900001,
        difficulty: 42,
        sourceTimestamp: sourceTs,
      },
      observedAt: observed,
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.body.data.block_height.value).toBe(900001);
      expect(result.body.provenance.source_timestamp).toBe(
        sourceTs.toISOString(),
      );
      expect(result.body.provenance.observed_at).toBe(observed.toISOString());
    }
  });

  it("observation mode fails closed when stale before settle", () => {
    const sourceTs = new Date("2026-11-20T18:00:00.000Z");
    const observed = new Date(
      sourceTs.getTime() + (DEFAULT_FRESHNESS_LIMIT_SECONDS + 10) * 1000,
    );
    const result = resolveProductDelivery({
      mode: "observation",
      observation: {
        blockHeight: 1,
        difficulty: 1,
        sourceTimestamp: sourceTs,
      },
      observedAt: observed,
    });
    expect(result.ok).toBe(false);
    expect(cancelsSettlement(result)).toBe(true);
    if (!result.ok) {
      expect(result.error).toBe("upstream_stale");
      expect(result.message).toBe(PUBLIC_STALE_MESSAGE);
    }
  });

  it("keeps product out of live settle-registered routes when flags off", () => {
    const routes = buildPaidRoutes(harnessConfig);
    expect(Object.keys(routes)).toEqual(["GET /v1/paid/ping"]);
    expect(routes).not.toHaveProperty("GET /v1/paid/insights/network-overview");
  });

  it("settle-registers product only when dual TA-221 flags are on", () => {
    const closed = buildPaidRoutes({
      ...harnessConfig,
      productEnabled: true,
      productDeliveryReady: false,
    });
    expect(closed).not.toHaveProperty("GET /v1/paid/insights/network-overview");

    const open = buildPaidRoutes({
      ...harnessConfig,
      productEnabled: true,
      productDeliveryReady: true,
    });
    expect(open).toHaveProperty("GET /v1/paid/insights/network-overview");
    const product = open["GET /v1/paid/insights/network-overview"];
    expect(product?.accepts.price).toBe(DEFAULT_PRODUCT_PRICE);
    expect(product?.accepts.network).toBe(NETWORK_BASE_SEPOLIA);
  });

  it("Gate B1: eip155:8453 + dual flags settle-register product (MAINNET_OPT_IN via resolveCdpConfig)", () => {
    const mainnetOpenFlags = {
      ...harnessConfig,
      network: NETWORK_BASE_MAINNET,
      productEnabled: true,
      productDeliveryReady: true,
    };
    expect(productSettleRegistrationOpen(mainnetOpenFlags)).toBe(true);
    const routes = buildPaidRoutes(mainnetOpenFlags);
    expect(routes).toHaveProperty("GET /v1/paid/insights/network-overview");
    const product = routes["GET /v1/paid/insights/network-overview"];
    expect(product?.accepts.price).toBe(DEFAULT_PRODUCT_PRICE);
    expect(product?.accepts.network).toBe(NETWORK_BASE_MAINNET);
    expect(Object.keys(routes).sort()).toEqual(
      ["GET /v1/paid/insights/network-overview", "GET /v1/paid/ping"].sort(),
    );
  });
});

describe("D2 cancel-settle harness (mocked facilitator)", () => {
  it("Gate B1: unpaid mainnet product returns 402 with PAYMENT-REQUIRED", async () => {
    const originalFetch = globalThis.fetch;
    const mainnetSupported = {
      kinds: [
        {
          x402Version: 2,
          scheme: "exact",
          network: "eip155:8453",
        },
      ],
      extensions: [] as string[],
      signers: {} as Record<string, string[]>,
    };

    globalThis.fetch = (async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.includes("/platform/v2/x402/supported")) {
        return Response.json(mainnetSupported);
      }
      if (
        url.includes("/platform/v2/x402/verify") ||
        url.includes("/platform/v2/x402/settle")
      ) {
        return new Response("unexpected facilitator call on unpaid request", {
          status: 500,
        });
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    try {
      const { app, resourceServer } = buildProductCancelSettleHarness({
        config: {
          ...harnessConfig,
          network: NETWORK_BASE_MAINNET,
          productEnabled: true,
          productDeliveryReady: true,
        },
        deliveryStub: { mode: "unavailable" },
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
      const accepts = decoded.accepts as
        Array<{ network?: string; maxAmountRequired?: string }> | undefined;
      expect(Array.isArray(accepts) && accepts.length > 0).toBe(true);
      expect(JSON.stringify(decoded)).toContain("eip155:8453");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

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

  it("TA-235: paid path cannot use static fixture as fresh; settle cancelled", async () => {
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
        return new Response("settle must not run", { status: 500 });
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    try {
      expect(PAID_NETWORK_OVERVIEW_FIXTURE.provenance.source_timestamp).toBe(
        "2026-11-18T12:00:00.000Z",
      );
      const { app, resourceServer } = buildProductCancelSettleHarness({
        config: harnessConfig,
        deliveryStub: {
          mode: "fresh",
          envelope: PAID_NETWORK_OVERVIEW_FIXTURE,
          observedAt: new Date("2026-11-20T20:00:00.000Z"),
        },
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

      expect(paid.status).toBe(503);
      const body = (await paid.json()) as Record<string, unknown>;
      expect(body.error).toBe("upstream_stale");
      expect(body.message).toBe(PUBLIC_STALE_MESSAGE);
      expect(body.resource).toBe("btc.network_overview");
      expect(verifyCalls).toBeGreaterThanOrEqual(1);
      expect(settleCalls).toBe(0);
      expect(Object.keys(buildPaidRoutes(harnessConfig))).toEqual([
        "GET /v1/paid/ping",
      ]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("offline mocked fresh Option B path returns rights-cleared envelope", async () => {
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
          transaction: "0xbeef",
          network: "eip155:84532",
        });
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    try {
      const now = new Date("2026-11-20T20:00:00.000Z");
      const { app, resourceServer } = buildProductCancelSettleHarness({
        config: harnessConfig,
        deliveryStub: {
          mode: "observation",
          observation: {
            blockHeight: PAID_NETWORK_OVERVIEW_FIXTURE.data.block_height.value,
            difficulty: PAID_NETWORK_OVERVIEW_FIXTURE.data.difficulty.value,
            sourceTimestamp: new Date(now.getTime() - 5_000),
            source: "public-chain",
          },
          observedAt: now,
        },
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
      const accepted = accepts[0];

      const paid = await app.request(
        "https://worker.test/v1/paid/insights/network-overview",
        {
          headers: {
            "PAYMENT-SIGNATURE": encodePaymentSignature({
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
                  nonce: "0x02",
                },
              },
            }),
          },
        },
      );

      expect(paid.status).toBe(200);
      const body = (await paid.json()) as Record<string, unknown>;
      assertNoHiFields(body);
      expect(body.resource).toBe("btc.network_overview");
      expect(body.status).toBe("ok");
      expect(body).not.toHaveProperty("hashrate_eh_s");
      const data = body.data as Record<string, unknown>;
      expect(data.block_height).toEqual({ value: 927412, unit: "blocks" });
      expect(verifyCalls).toBeGreaterThanOrEqual(1);
      // Harness mounts middleware for offline proof only; live Worker keeps
      // product settle registration off (asserted separately).
      expect(settleCalls).toBeGreaterThanOrEqual(1);
      expect(Object.keys(buildPaidRoutes(harnessConfig))).toEqual([
        "GET /v1/paid/ping",
      ]);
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

describe("Lead 1: verify→handler→settle content withhold (@x402/hono 2.32.0)", () => {
  const freshObservationStub = {
    mode: "observation" as const,
    observation: {
      blockHeight: PAID_NETWORK_OVERVIEW_FIXTURE.data.block_height.value,
      difficulty: PAID_NETWORK_OVERVIEW_FIXTURE.data.difficulty.value,
      sourceTimestamp: new Date("2026-11-20T19:59:55.000Z"),
      source: "public-chain" as const,
    },
    observedAt: new Date("2026-11-20T20:00:00.000Z"),
  };

  function looksLikeOptionBBody(body: Record<string, unknown>): boolean {
    return (
      body.resource === "btc.network_overview" &&
      body.status === "ok" &&
      typeof body.data === "object" &&
      body.data !== null
    );
  }

  async function paidChallengeAndHeaders(app: {
    request: (
      input: string,
      init?: RequestInit,
    ) => Response | Promise<Response>;
  }): Promise<{
    paymentHeaders: HeadersInit;
    accepted: Record<string, unknown>;
  }> {
    const challenge = await app.request(
      "https://worker.test/v1/paid/insights/network-overview",
    );
    expect(challenge.status).toBe(402);
    const paymentRequired =
      challenge.headers.get("PAYMENT-REQUIRED") ||
      challenge.headers.get("payment-required");
    const decoded = decodePaymentRequired(paymentRequired);
    const accepts = decoded.accepts as Array<Record<string, unknown>>;
    const accepted = accepts[0];
    const paymentHeaders = {
      "PAYMENT-SIGNATURE": encodePaymentSignature({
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
            nonce: "0xdeadbeef",
          },
        },
      }),
    };
    return { paymentHeaders, accepted };
  }

  it("withholds Option B body when concurrent same X-PAYMENT second settle fails", async () => {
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
        // Sync increment: first settle succeeds, later settles fail (replay).
        settleCalls += 1;
        if (settleCalls === 1) {
          return Response.json({
            success: true,
            transaction: "0xfirst",
            network: "eip155:84532",
            settleId: "settle-first",
          });
        }
        return Response.json({
          success: false,
          errorReason: "invalid_exact_evm_payload_authorization_invalid",
          errorMessage: "payment already settled / replay",
          network: "eip155:84532",
          transaction: "",
        });
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    try {
      const { app, resourceServer } = buildProductCancelSettleHarness({
        config: {
          ...harnessConfig,
          productEnabled: true,
          productDeliveryReady: true,
        },
        deliveryStub: freshObservationStub,
      });
      await resourceServer.initialize();
      const { paymentHeaders } = await paidChallengeAndHeaders(app);

      const [first, second] = await Promise.all([
        app.request("https://worker.test/v1/paid/insights/network-overview", {
          headers: paymentHeaders,
        }),
        app.request("https://worker.test/v1/paid/insights/network-overview", {
          headers: paymentHeaders,
        }),
      ]);

      expect(verifyCalls).toBeGreaterThanOrEqual(2);
      expect(settleCalls).toBe(2);

      const bodies = [
        {
          status: first.status,
          body: (await first.json()) as Record<string, unknown>,
        },
        {
          status: second.status,
          body: (await second.json()) as Record<string, unknown>,
        },
      ];
      const successes = bodies.filter(
        (entry) => entry.status === 200 && looksLikeOptionBBody(entry.body),
      );
      const failures = bodies.filter((entry) => entry.status !== 200);

      expect(successes).toHaveLength(1);
      expect(failures).toHaveLength(1);
      // Failed settle must replace/withhold the buffered handler body.
      expect(looksLikeOptionBBody(failures[0].body)).toBe(false);
      expect(failures[0].status).toBe(402);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("withholds Option B body on sequential replay after successful settle", async () => {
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
        if (settleCalls === 1) {
          return Response.json({
            success: true,
            transaction: "0xok",
            network: "eip155:84532",
            settleId: "settle-ok",
          });
        }
        return Response.json({
          success: false,
          errorReason: "invalid_exact_evm_payload_authorization_invalid",
          errorMessage: "payment already settled / replay",
          network: "eip155:84532",
          transaction: "",
        });
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    try {
      const { app, resourceServer } = buildProductCancelSettleHarness({
        config: {
          ...harnessConfig,
          productEnabled: true,
          productDeliveryReady: true,
        },
        deliveryStub: freshObservationStub,
      });
      await resourceServer.initialize();
      const { paymentHeaders } = await paidChallengeAndHeaders(app);

      const first = await app.request(
        "https://worker.test/v1/paid/insights/network-overview",
        { headers: paymentHeaders },
      );
      expect(first.status).toBe(200);
      const firstBody = (await first.json()) as Record<string, unknown>;
      expect(looksLikeOptionBBody(firstBody)).toBe(true);

      const replay = await app.request(
        "https://worker.test/v1/paid/insights/network-overview",
        { headers: paymentHeaders },
      );
      expect(settleCalls).toBe(2);
      expect(replay.status).toBe(402);
      const replayBody = (await replay.json()) as Record<string, unknown>;
      expect(looksLikeOptionBBody(replayBody)).toBe(false);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
