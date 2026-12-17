/**
 * CDP Path B session payment gate (Gate 2 / paid MCP) — unit tests.
 * Mocked resource server only; no live facilitator / settle / deploy.
 */

import { beforeEach, describe, expect, it } from "vitest";
import { encodePaymentSignatureHeader } from "@x402/core/http";
import type { x402ResourceServer } from "@x402/core/server";
import type { PaymentPayload } from "@x402/core/types";
import {
  agreePayerCaip10,
  createCdpSessionPaymentGate,
  exactUsdPricesCollide,
  normalizePayerCaip10,
  paidSessionResourcePath,
  paymentAcceptedMatchesRow,
  paymentPayloadIdempotencyKey,
  paymentResourceBoundToSession,
  resetSessionCdpServerCacheForTests,
  sessionExactCollidesWithOpenSkus,
  sessionPriceCollidesWithProduct,
  sessionProofFromSettle,
} from "../src/cdp-session-gate";
import { paidMcpChallengeResourceDescription } from "../src/discovery";
import { NETWORK_BASE_SEPOLIA, type CdpRuntimeConfig } from "../src/env";
import type { PaidRouteRow } from "../src/paid-routes";

const TX = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const PAYER = "0x0000000000000000000000000000000000000001";
const PAY_TO = "0x00000000000000000000000000000000000000aA" as `0x${string}`;

const config: CdpRuntimeConfig = {
  apiKeyId: "organizations/test/apiKeys/test-key-id",
  apiKeySecret: "test-secret",
  facilitatorEndpoint: "https://api.cdp.coinbase.com/platform/v2/x402",
  payToAddress: PAY_TO,
  network: NETWORK_BASE_SEPOLIA,
  // Staging-like: ping $0.001 distinct from session/product $0.01.
  price: "$0.001",
  productPrice: "$0.01",
  productEnabled: false,
  productDeliveryReady: false,
};

function btcRow(overrides: Partial<PaidRouteRow> = {}): PaidRouteRow {
  return {
    slug: "btc-insights",
    kind: "mcp",
    price: "$0.01",
    network: "eip155:84532",
    enabled: true,
    gatewayPath: "/registry/btc-insights/",
    sessionWindowSeconds: 3600,
    sessionCallCap: 10,
    sessionRateLimit: 10,
    requiredScope: "mcp-servers-restricted/btc-insights",
    ...overrides,
  };
}

function paymentPayload(accepted: Record<string, unknown>): PaymentPayload {
  return {
    x402Version: 2,
    resource: {
      url: "https://worker.test/v1/paid/mcp/btc-insights",
    },
    accepted,
    payload: {
      signature: "0xsig",
      authorization: {
        from: PAYER,
        to: PAY_TO,
        value: "10000",
        validAfter: "0",
        validBefore: "9999999999",
        nonce: "0x01",
      },
    },
  } as unknown as PaymentPayload;
}

function mockServer(opts: {
  requirements?: Array<Record<string, unknown>>;
  verifyValid?: boolean;
  settleSuccess?: boolean;
  settleTx?: string;
  settlePayer?: string;
  throwOnInit?: boolean;
  throwOnVerify?: boolean;
  throwOnSettle?: boolean;
  settleDelayMs?: number;
  onSettle?: () => void;
  onSettleExtensions?: (extensions: unknown, payload: unknown) => void;
}): x402ResourceServer {
  const requirements = (opts.requirements ?? [
    {
      scheme: "exact",
      network: "eip155:84532",
      asset: "0x036CbD99040fF1234567890abcdef036CbD99040",
      amount: "10000",
      payTo: PAY_TO,
      maxTimeoutSeconds: 300,
      extra: {},
    },
  ]) as never;
  return {
    async initialize() {
      if (opts.throwOnInit) {
        throw new Error("init failed");
      }
    },
    async buildPaymentRequirements() {
      return requirements;
    },
    async createPaymentRequiredResponse(
      _requirements: unknown,
      resource?: { description?: string },
    ) {
      return {
        x402Version: 2,
        error: "Payment required",
        resource: { url: "https://worker.test/v1/paid/mcp/btc-insights" },
        accepts: requirements,
        description: resource?.description,
      };
    },
    findMatchingRequirements(_available: unknown, payload: PaymentPayload) {
      return payload.accepted as never;
    },
    async verifyPayment() {
      if (opts.throwOnVerify) {
        throw new Error("verify boom");
      }
      return {
        isValid: opts.verifyValid !== false,
        payer: PAYER,
      };
    },
    async settlePayment(
      payload: unknown,
      _requirements: unknown,
      extensions: unknown,
    ) {
      opts.onSettleExtensions?.(extensions, payload);
      opts.onSettle?.();
      if (opts.settleDelayMs) {
        await new Promise((resolve) => setTimeout(resolve, opts.settleDelayMs));
      }
      if (opts.throwOnSettle) {
        throw new Error("settle boom");
      }
      return {
        success: opts.settleSuccess !== false,
        transaction: opts.settleTx ?? TX,
        network: "eip155:84532",
        payer: opts.settlePayer ?? PAYER,
        amount: "10000",
      };
    },
  } as unknown as x402ResourceServer;
}

describe("cdp-session-gate helpers", () => {
  beforeEach(() => {
    resetSessionCdpServerCacheForTests();
  });

  it("builds session resource paths", () => {
    expect(paidSessionResourcePath({ kind: "mcp", slug: "btc-insights" })).toBe(
      "/v1/paid/mcp/btc-insights",
    );
  });

  it("normalizes CAIP-10 payers and rejects pipes", () => {
    expect(normalizePayerCaip10("eip155:84532", PAYER)).toBe(
      `eip155:84532:${PAYER.toLowerCase()}`,
    );
    expect(normalizePayerCaip10("eip155:84532", `eip155:84532:${PAYER}`)).toBe(
      `eip155:84532:${PAYER.toLowerCase()}`,
    );
    expect(normalizePayerCaip10("eip155:84532", "eip155:84532:0xevil|x")).toBe(
      null,
    );
    expect(normalizePayerCaip10("eip155:84532", "not-an-address")).toBe(null);
  });

  it("maps settle proof to tx:{hash} settleRef + paydigest idempotency", async () => {
    const payload = paymentPayload({
      scheme: "exact",
      network: "eip155:84532",
    });
    const digestKey = await paymentPayloadIdempotencyKey(payload);
    expect(digestKey.startsWith("paydigest:")).toBe(true);
    const ok = await sessionProofFromSettle({
      settle: {
        success: true,
        transaction: TX,
        network: "eip155:84532",
        payer: PAYER,
      },
      network: "eip155:84532",
      paymentPayload: payload,
    });
    expect(ok).toEqual({
      payer: `eip155:84532:${PAYER.toLowerCase()}`,
      settleRef: `tx:${TX}`,
      idempotencyKey: digestKey,
      grantId: `tx:${TX}`,
    });

    const bad = await sessionProofFromSettle({
      settle: {
        success: true,
        transaction: "0xdead",
        network: "eip155:84532",
        payer: PAYER,
      },
      network: "eip155:84532",
      paymentPayload: payload,
    });
    expect(bad).toEqual({ error: "invalid_tx" });
  });

  it("binds PAYMENT-SIGNATURE resource to the session path and origin", () => {
    const payload = paymentPayload({
      scheme: "exact",
      network: "eip155:84532",
    });
    expect(
      paymentResourceBoundToSession(
        payload,
        "https://worker.test/v1/paid/mcp/btc-insights",
        "/v1/paid/mcp/btc-insights",
      ),
    ).toBe(true);
    expect(
      paymentResourceBoundToSession(
        {
          ...payload,
          resource: {
            url: "https://worker.test/v1/paid/insights/network-overview",
          },
        } as PaymentPayload,
        "https://worker.test/v1/paid/mcp/btc-insights",
        "/v1/paid/mcp/btc-insights",
      ),
    ).toBe(false);
    expect(
      paymentResourceBoundToSession(
        {
          ...payload,
          resource: {
            url: "https://another-origin.example/v1/paid/mcp/btc-insights",
          },
        } as PaymentPayload,
        "https://worker.test/v1/paid/mcp/btc-insights",
        "/v1/paid/mcp/btc-insights",
      ),
    ).toBe(false);
    expect(
      paymentResourceBoundToSession(
        {
          ...payload,
          resource: { url: "/v1/paid/mcp/btc-insights" },
        } as PaymentPayload,
        "https://worker.test/v1/paid/mcp/btc-insights",
        "/v1/paid/mcp/btc-insights",
      ),
    ).toBe(false);
  });

  it("detects Exact USD collisions across open Path B SKUs", () => {
    expect(exactUsdPricesCollide("$0.01", "$0.01")).toBe(true);
    expect(exactUsdPricesCollide("$0.001", "$0.01")).toBe(false);
    expect(sessionPriceCollidesWithProduct("$0.01", "$0.01")).toBe(true);
    expect(
      sessionExactCollidesWithOpenSkus("$0.01", {
        price: "$0.001",
        productPrice: "$0.01",
        productEnabled: false,
      }),
    ).toBe(false);
    expect(
      sessionExactCollidesWithOpenSkus("$0.001", {
        price: "$0.001",
        productPrice: "$0.01",
        productEnabled: false,
      }),
    ).toBe(true);
    expect(
      sessionExactCollidesWithOpenSkus("$0.01", {
        price: "$0.001",
        productPrice: "$0.01",
        productEnabled: true,
      }),
    ).toBe(true);
  });

  it("fail-closes session settle when product is open at the same price", async () => {
    const gate = createCdpSessionPaymentGate({
      config: { ...config, productEnabled: true, productPrice: "$0.01" },
      getServer: async () => mockServer({}),
    });
    const response = await gate.requirePayment({
      request: new Request("https://worker.test/v1/paid/mcp/btc-insights", {
        method: "POST",
      }),
      row: btcRow({ price: "$0.01" }),
      requestId: "rid-price-collision",
    });
    expect(response).toBeInstanceOf(Response);
    expect((response as Response).status).toBe(503);
  });

  it("fail-closes session settle when price matches diagnostic ping", async () => {
    const gate = createCdpSessionPaymentGate({
      config: { ...config, price: "$0.001", productEnabled: false },
      getServer: async () => mockServer({}),
    });
    const response = await gate.requirePayment({
      request: new Request("https://worker.test/v1/paid/mcp/btc-insights", {
        method: "POST",
      }),
      row: btcRow({ price: "$0.001" }),
      requestId: "rid-ping-collision",
    });
    expect(response).toBeInstanceOf(Response);
    expect((response as Response).status).toBe(503);
  });

  it("rejects settle proof when facilitator network mismatches row", async () => {
    const payload = paymentPayload({
      scheme: "exact",
      network: "eip155:84532",
    });
    const badNet = await sessionProofFromSettle({
      settle: {
        success: true,
        transaction: TX,
        network: "eip155:8453",
        payer: PAYER,
      },
      network: "eip155:84532",
      paymentPayload: payload,
    });
    expect(badNet).toEqual({ error: "invalid_network" });
  });
});

describe("createCdpSessionPaymentGate", () => {
  beforeEach(() => {
    resetSessionCdpServerCacheForTests();
  });

  it("challenges unpaid requests with PAYMENT-REQUIRED + JSON body", async () => {
    const gate = createCdpSessionPaymentGate({
      config,
      getServer: async () => mockServer({}),
    });
    const response = await gate.requirePayment({
      request: new Request("https://worker.test/v1/paid/mcp/btc-insights", {
        method: "POST",
      }),
      row: btcRow(),
      requestId: "rid-unpaid",
    });
    expect(response).toBeInstanceOf(Response);
    const res = response as Response;
    expect(res.status).toBe(402);
    expect(res.headers.get("PAYMENT-REQUIRED")).toBeTruthy();
    const body = (await res.json()) as {
      error?: string;
      session?: { call_cap?: number };
      accepts?: unknown;
    };
    expect(body.error).toBe("payment_required");
    expect(body.session?.call_cap).toBe(10);
    expect(Array.isArray(body.accepts)).toBe(true);
    expect(
      (body.accepts as Array<{ amount?: string; payTo?: string }>)[0]?.amount,
    ).toBe("10000");
    const paymentRequired = res.headers.get("PAYMENT-REQUIRED");
    expect(paymentRequired).toBeTruthy();
    const decoded = JSON.parse(atob(paymentRequired as string)) as {
      description?: string;
    };
    // Mock mirrors resource.description onto top-level description.
    expect(decoded.description).toBe(paidMcpChallengeResourceDescription(null));
    expect(decoded.description?.startsWith("Use when")).toBe(false);
  });

  it("verifies + settles payment and returns SessionPaymentProof", async () => {
    const accepted = {
      scheme: "exact",
      network: "eip155:84532",
      asset: "0x036CbD99040fF1234567890abcdef036CbD99040",
      amount: "10000",
      payTo: PAY_TO,
      maxTimeoutSeconds: 300,
      extra: {},
    };
    const payload = paymentPayload(accepted);
    const digestKey = await paymentPayloadIdempotencyKey(payload);
    const gate = createCdpSessionPaymentGate({
      config,
      getServer: async () => mockServer({}),
    });
    const proof = await gate.requirePayment({
      request: new Request("https://worker.test/v1/paid/mcp/btc-insights", {
        method: "POST",
        headers: {
          "PAYMENT-SIGNATURE": encodePaymentSignatureHeader(payload),
        },
      }),
      row: btcRow(),
      requestId: "rid-paid",
    });
    expect(proof).not.toBeInstanceOf(Response);
    expect(proof).toMatchObject({
      settleRef: `tx:${TX}`,
      idempotencyKey: digestKey,
      payer: `eip155:84532:${PAYER.toLowerCase()}`,
    });
  });

  it("rejects PAYMENT-SIGNATURE bound to a different resource", async () => {
    const accepted = {
      scheme: "exact",
      network: "eip155:84532",
      amount: "10000",
      payTo: PAY_TO,
      maxTimeoutSeconds: 300,
      extra: {},
    };
    const foreign = {
      ...paymentPayload(accepted),
      resource: {
        url: "https://worker.test/v1/paid/insights/network-overview",
      },
    } as PaymentPayload;
    const gate = createCdpSessionPaymentGate({
      config,
      getServer: async () => mockServer({}),
    });
    const response = await gate.requirePayment({
      request: new Request("https://worker.test/v1/paid/mcp/btc-insights", {
        method: "POST",
        headers: {
          "PAYMENT-SIGNATURE": encodePaymentSignatureHeader(foreign),
        },
      }),
      row: btcRow(),
      requestId: "rid-foreign-resource",
    });
    expect(response).toBeInstanceOf(Response);
    expect((response as Response).status).toBe(402);
  });

  it("returns 503 (not unpaid 402) when settle fails after verify", async () => {
    const accepted = {
      scheme: "exact",
      network: "eip155:84532",
      amount: "10000",
      payTo: PAY_TO,
      maxTimeoutSeconds: 300,
      extra: {},
    };
    const gate = createCdpSessionPaymentGate({
      config,
      getServer: async () => mockServer({ settleSuccess: false }),
    });
    const response = await gate.requirePayment({
      request: new Request("https://worker.test/v1/paid/mcp/btc-insights", {
        method: "POST",
        headers: {
          "PAYMENT-SIGNATURE": encodePaymentSignatureHeader(
            paymentPayload(accepted),
          ),
        },
      }),
      row: btcRow(),
      requestId: "rid-settle-fail",
    });
    expect(response).toBeInstanceOf(Response);
    expect((response as Response).status).toBe(503);
    const body = (await (response as Response).json()) as { error?: string };
    expect(body.error).toBe("payment_unavailable");
  });

  it("returns 402 when verify fails (no free forward)", async () => {
    const accepted = {
      scheme: "exact",
      network: "eip155:84532",
      amount: "10000",
      payTo: PAY_TO,
      maxTimeoutSeconds: 300,
      extra: {},
    };
    const gate = createCdpSessionPaymentGate({
      config,
      getServer: async () => mockServer({ verifyValid: false }),
    });
    const response = await gate.requirePayment({
      request: new Request("https://worker.test/v1/paid/mcp/btc-insights", {
        method: "POST",
        headers: {
          "PAYMENT-SIGNATURE": encodePaymentSignatureHeader(
            paymentPayload(accepted),
          ),
        },
      }),
      row: btcRow(),
      requestId: "rid-bad-verify",
    });
    expect(response).toBeInstanceOf(Response);
    expect((response as Response).status).toBe(402);
  });

  it("fail-closes when settle returns malformed tx (no invented settle_id)", async () => {
    const accepted = {
      scheme: "exact",
      network: "eip155:84532",
      amount: "10000",
      payTo: PAY_TO,
      maxTimeoutSeconds: 300,
      extra: {},
    };
    const gate = createCdpSessionPaymentGate({
      config,
      getServer: async () => mockServer({ settleTx: "0xbad" }),
    });
    const response = await gate.requirePayment({
      request: new Request("https://worker.test/v1/paid/mcp/btc-insights", {
        method: "POST",
        headers: {
          "PAYMENT-SIGNATURE": encodePaymentSignatureHeader(
            paymentPayload(accepted),
          ),
        },
      }),
      row: btcRow(),
      requestId: "rid-bad-tx",
    });
    expect(response).toBeInstanceOf(Response);
    expect((response as Response).status).toBe(503);
  });

  it("challenges unpaid mainnet session when config+row agree (MAINNET_OPT_IN via resolveCdpConfig)", async () => {
    const gate = createCdpSessionPaymentGate({
      config: {
        ...config,
        network: "eip155:8453",
        // Session listing $0.01; ping Exact-distinct at $0.001. Product off.
        price: "$0.001",
        productPrice: "$0.01",
        productEnabled: false,
        productDeliveryReady: false,
      },
      getServer: async () => mockServer({}),
    });
    const response = await gate.requirePayment({
      request: new Request("https://worker.test/v1/paid/mcp/btc-insights", {
        method: "POST",
      }),
      row: btcRow({ network: "eip155:8453", price: "$0.01" }),
      requestId: "rid-mainnet",
    });
    expect(response).toBeInstanceOf(Response);
    const res = response as Response;
    expect(res.status).toBe(402);
    expect(res.headers.get("PAYMENT-REQUIRED")).toBeTruthy();
    const body = (await res.json()) as {
      error?: string;
      accepts?: unknown;
    };
    expect(body.error).toBe("payment_required");
    const header = res.headers.get("PAYMENT-REQUIRED");
    expect(header).toBeTruthy();
    const decoded = JSON.parse(atob(header as string)) as { accepts?: unknown };
    expect(body.accepts).toEqual(decoded.accepts);
    expect(Array.isArray(body.accepts)).toBe(true);
  });

  it("fail-closes when mainnet session Exact collides with ping/product", async () => {
    const gate = createCdpSessionPaymentGate({
      config: {
        ...config,
        network: "eip155:8453",
        price: "$0.01",
        productPrice: "$0.01",
        productEnabled: true,
        productDeliveryReady: true,
      },
      getServer: async () => mockServer({}),
    });
    const response = await gate.requirePayment({
      request: new Request("https://worker.test/v1/paid/mcp/btc-insights", {
        method: "POST",
      }),
      row: btcRow({ network: "eip155:8453", price: "$0.01" }),
      requestId: "rid-mainnet-collide",
    });
    expect(response).toBeInstanceOf(Response);
    expect((response as Response).status).toBe(503);
  });

  it("scopes settle-proof cache to kind/slug (no cross-route reuse)", async () => {
    const accepted = {
      scheme: "exact",
      network: "eip155:84532",
      amount: "10000",
      payTo: PAY_TO,
      maxTimeoutSeconds: 300,
      extra: {},
    };
    let settleCalls = 0;
    const gate = createCdpSessionPaymentGate({
      config,
      getServer: async () =>
        mockServer({
          onSettle: () => {
            settleCalls += 1;
          },
        }),
    });
    const payload = paymentPayload(accepted);
    const first = await gate.requirePayment({
      request: new Request("https://worker.test/v1/paid/mcp/btc-insights", {
        method: "POST",
        headers: {
          "PAYMENT-SIGNATURE": encodePaymentSignatureHeader(payload),
        },
      }),
      row: btcRow(),
      requestId: "rid-route-a",
    });
    expect(first).not.toBeInstanceOf(Response);
    expect(settleCalls).toBe(1);

    // Rewrite unsigned resource.url to another route (digest still covers auth).
    const rewritten = {
      ...payload,
      resource: { url: "https://worker.test/v1/paid/mcp/other-slug" },
    } as PaymentPayload;
    const cross = await gate.requirePayment({
      request: new Request("https://worker.test/v1/paid/mcp/other-slug", {
        method: "POST",
        headers: {
          "PAYMENT-SIGNATURE": encodePaymentSignatureHeader(rewritten),
        },
      }),
      row: btcRow({ slug: "other-slug" }),
      requestId: "rid-route-b",
    });
    // Must not return route-a's cached proof object for a different slug.
    expect(cross).not.toBe(first);
    expect(settleCalls).toBe(2);
  });

  it("builds fresh failure Responses per concurrent waiter requestId", async () => {
    const accepted = {
      scheme: "exact",
      network: "eip155:84532",
      amount: "10000",
      payTo: PAY_TO,
      maxTimeoutSeconds: 300,
      extra: {},
    };
    let settleCalls = 0;
    const gate = createCdpSessionPaymentGate({
      config,
      getServer: async () =>
        mockServer({
          settleSuccess: false,
          settleDelayMs: 40,
          onSettle: () => {
            settleCalls += 1;
          },
        }),
    });
    const headers = {
      "PAYMENT-SIGNATURE": encodePaymentSignatureHeader(
        paymentPayload(accepted),
      ),
    };
    const [a, b] = await Promise.all([
      gate.requirePayment({
        request: new Request("https://worker.test/v1/paid/mcp/btc-insights", {
          method: "POST",
          headers,
        }),
        row: btcRow(),
        requestId: "rid-concurrent-a",
      }),
      gate.requirePayment({
        request: new Request("https://worker.test/v1/paid/mcp/btc-insights", {
          method: "POST",
          headers,
        }),
        row: btcRow(),
        requestId: "rid-concurrent-b",
      }),
    ]);
    expect(settleCalls).toBe(1);
    expect(a).toBeInstanceOf(Response);
    expect(b).toBeInstanceOf(Response);
    expect((a as Response).status).toBe(503);
    expect((b as Response).status).toBe(503);
    expect((a as Response).headers.get("X-Request-ID")).toBe(
      "rid-concurrent-a",
    );
    expect((b as Response).headers.get("X-Request-ID")).toBe(
      "rid-concurrent-b",
    );
    // Bodies must each be readable (not a shared one-shot stream).
    const bodyA = (await (a as Response).json()) as { error?: string };
    const bodyB = (await (b as Response).json()) as { error?: string };
    expect(bodyA.error).toBe("payment_unavailable");
    expect(bodyB.error).toBe("payment_unavailable");
  });

  it("settles a hashless session payment with the verified tool name", async () => {
    const accepted = {
      scheme: "exact",
      network: "eip155:84532",
      amount: "10000",
      payTo: PAY_TO,
      maxTimeoutSeconds: 300,
      extra: {},
    };
    const settled: Array<{ type?: string; toolName?: string; url?: string }> =
      [];
    const gate = createCdpSessionPaymentGate({
      config,
      getServer: async () =>
        mockServer({
          onSettleExtensions: (extensions, payload) => {
            const bazaar = extensions as {
              bazaar?: {
                info?: { input?: { type?: string; toolName?: string } };
              };
            };
            const input = bazaar.bazaar?.info?.input;
            const resource = (payload as { resource?: { url?: string } })
              .resource;
            settled.push({
              type: input?.type,
              toolName: input?.toolName,
              url: resource?.url,
            });
          },
        }),
    });
    const hashless = paymentPayload(accepted);
    const verified = await gate.verifyOpeningPayment({
      request: new Request("https://worker.test/v1/paid/mcp/btc-insights", {
        method: "POST",
        headers: {
          "PAYMENT-SIGNATURE": encodePaymentSignatureHeader(hashless),
        },
      }),
      row: btcRow({ allowedTools: ["get_network_overview"] }),
      requestId: "rid-hashless-tool",
      toolName: "get_network_overview",
    });
    expect(verified).not.toBeInstanceOf(Response);
    const opened = verified as Exclude<typeof verified, Response>;
    expect(opened.toolName).toBe("get_network_overview");
    const proof = await gate.settleVerifiedPayment({
      verified: opened,
      row: btcRow({ allowedTools: ["get_network_overview"] }),
      requestId: "rid-hashless-tool-settle",
    });
    expect(proof).not.toBeInstanceOf(Response);
    expect(settled).toEqual([
      {
        type: "http",
        toolName: undefined,
        url: "https://worker.test/v1/paid/mcp/btc-insights",
      },
    ]);

    const base = paymentPayload(accepted);
    const fragmented = {
      ...base,
      resource: {
        url: "https://worker.test/v1/paid/mcp/btc-insights#get_network_overview",
      },
      payload: {
        signature: "0xsig",
        authorization: {
          from: PAYER,
          to: PAY_TO,
          value: "10000",
          validAfter: "0",
          validBefore: "9999999999",
          nonce: "0x02",
        },
      },
    } as PaymentPayload;
    const verifiedFragment = await gate.verifyOpeningPayment({
      request: new Request("https://worker.test/v1/paid/mcp/btc-insights", {
        method: "POST",
        headers: {
          "PAYMENT-SIGNATURE": encodePaymentSignatureHeader(fragmented),
        },
      }),
      row: btcRow({ allowedTools: ["get_network_overview"] }),
      requestId: "rid-fragment-tool",
      toolName: "get_network_overview",
    });
    expect(verifiedFragment).not.toBeInstanceOf(Response);
    const openedFragment = verifiedFragment as Exclude<
      typeof verifiedFragment,
      Response
    >;
    const fragmentProof = await gate.settleVerifiedPayment({
      verified: openedFragment,
      row: btcRow({ allowedTools: ["get_network_overview"] }),
      requestId: "rid-fragment-tool-settle",
    });
    expect(fragmentProof).not.toBeInstanceOf(Response);
    expect(settled).toEqual([
      {
        type: "http",
        toolName: undefined,
        url: "https://worker.test/v1/paid/mcp/btc-insights",
      },
      {
        type: "mcp",
        toolName: "get_network_overview",
        url: "https://worker.test/v1/paid/mcp/btc-insights#get_network_overview",
      },
    ]);
  });

  it("rejects accepted amount that does not match row price", () => {
    const payload = paymentPayload({
      scheme: "exact",
      network: "eip155:84532",
      amount: "1",
      payTo: PAY_TO,
    });
    expect(paymentAcceptedMatchesRow(payload, btcRow())).toBe(false);
  });

  it("agreePayerCaip10 fails closed on disagreeing sources", () => {
    expect(
      agreePayerCaip10("eip155:84532", [
        PAYER,
        "0x0000000000000000000000000000000000000002",
      ]),
    ).toBeNull();
    expect(agreePayerCaip10("eip155:84532", [PAYER, PAYER])).toBe(
      `eip155:84532:${PAYER.toLowerCase()}`,
    );
  });
});
