/**
 * AppSec VERIFY + regression — PR #76 leads (base HEAD 209e4fc).
 * Vitest + mocks only. No live CDP / Sepolia / staging / deploy.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { encodePaymentSignatureHeader } from "@x402/core/http";
import type { x402ResourceServer } from "@x402/core/server";
import type { PaymentPayload } from "@x402/core/types";
import {
  createCdpSessionPaymentGate,
  resetSessionCdpServerCacheForTests,
} from "../src/cdp-session-gate";
import {
  createEntitlementClientFromEnv,
  createSessionGrantEntitlementReporter,
} from "../src/entitlement-report";
import { NETWORK_BASE_SEPOLIA, type CdpRuntimeConfig } from "../src/env";
import { KeycloakClientCredentials } from "../src/idp/keycloak";
import type { PaidRouteRow } from "../src/paid-routes";
import { handlePaidSessionRequest } from "../src/session-handler";
import { InMemorySessionStore } from "../src/session-store";
import { SESSION_TOKEN_HEADER } from "../src/upstream/headers";

const TX = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const PAYER = "0x0000000000000000000000000000000000000001";
const PAY_TO = "0x00000000000000000000000000000000000000aA" as `0x${string}`;
const SIGNING_KEY = "test-session-signing-key-not-a-secret-for-ci";
const MCP_URL = "https://terrahash-x402.example/v1/paid/mcp/btc-insights";

const config: CdpRuntimeConfig = {
  apiKeyId: "organizations/test/apiKeys/test-key-id",
  apiKeySecret: "test-secret",
  facilitatorEndpoint: "https://api.cdp.coinbase.com/platform/v2/x402",
  payToAddress: PAY_TO,
  network: NETWORK_BASE_SEPOLIA,
  price: "$0.01",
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
    sessionCallCap: 100,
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

const accepted = {
  scheme: "exact",
  network: "eip155:84532",
  asset: "0x036CbD99040fF1234567890abcdef036CbD99040",
  amount: "10000",
  payTo: PAY_TO,
  maxTimeoutSeconds: 300,
  extra: {},
};

function mockIdp(): KeycloakClientCredentials {
  return new KeycloakClientCredentials({
    tokenUrl: "http://127.0.0.1:9/token",
    kind: "mcp",
    scope: "mcp-servers-restricted/btc-insights",
    clientSecret: "dummy",
    fetchImpl: async () =>
      new Response(
        JSON.stringify({ access_token: "kc-token", expires_in: 300 }),
        { status: 200 },
      ),
  });
}

function countingMockServer(opts: {
  settleCalls: { n: number };
  verifyValid?: boolean;
}): x402ResourceServer {
  return {
    async initialize() {},
    async buildPaymentRequirements() {
      return [accepted] as never;
    },
    async createPaymentRequiredResponse() {
      return {
        x402Version: 2,
        error: "Payment required",
        resource: { url: "https://worker.test/v1/paid/mcp/btc-insights" },
        accepts: [accepted],
      };
    },
    findMatchingRequirements(_available: unknown, payload: PaymentPayload) {
      return payload.accepted as never;
    },
    async verifyPayment() {
      return {
        isValid: opts.verifyValid !== false,
        payer: PAYER,
      };
    },
    async settlePayment() {
      opts.settleCalls.n += 1;
      return {
        success: true,
        transaction: TX,
        network: "eip155:84532",
        payer: PAYER,
        amount: "10000",
      };
    },
  } as unknown as x402ResourceServer;
}

function paidRequest(): Request {
  return new Request("https://worker.test/v1/paid/mcp/btc-insights", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "Mcp-Method": "tools/call",
      "PAYMENT-SIGNATURE": encodePaymentSignatureHeader(
        paymentPayload(accepted),
      ),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call" }),
  });
}

describe("#76 L1 — settle before grant (no re-settle on retry)", () => {
  beforeEach(() => {
    resetSessionCdpServerCacheForTests();
    vi.clearAllMocks();
  });

  it("settles once then 503 with no session when onGrantCreated fails", async () => {
    const settleCalls = { n: 0 };
    const store = new InMemorySessionStore();
    const putSpy = vi.spyOn(store, "put");
    const gate = createCdpSessionPaymentGate({
      config,
      getServer: async () => countingMockServer({ settleCalls }),
    });

    const res = await handlePaidSessionRequest(paidRequest(), "rid-l1-a", {
      rows: [btcRow()],
      store,
      forwarder: { forward: async () => new Response("ok") },
      idpFor: () => mockIdp(),
      paymentGate: gate,
      sessionSigningKey: SIGNING_KEY,
      onGrantCreated: async () => ({ ok: false, reason: "ledger_down" }),
    });

    expect(res?.status).toBe(503);
    expect(settleCalls.n).toBe(1);
    expect(putSpy).not.toHaveBeenCalled();
    expect(res?.headers.get(SESSION_TOKEN_HEADER)).toBeNull();
    const body = (await res!.json()) as { error?: string };
    expect(body.error).toBe("entitlement_ledger_unavailable");
  });

  it("retry reuses cached settle proof (no second settle) and grants when ledger recovers", async () => {
    const settleCalls = { n: 0 };
    const store = new InMemorySessionStore();

    const gate = createCdpSessionPaymentGate({
      config,
      // After first settle, facilitator would reject reuse (verify false).
      // Cached proof must short-circuit before verify/settle.
      getServer: async () =>
        countingMockServer({
          settleCalls,
          verifyValid: settleCalls.n === 0,
        }),
    });

    const first = await handlePaidSessionRequest(paidRequest(), "rid-l1-b1", {
      rows: [btcRow()],
      store,
      forwarder: { forward: async () => new Response("ok") },
      idpFor: () => mockIdp(),
      paymentGate: gate,
      sessionSigningKey: SIGNING_KEY,
      onGrantCreated: async () => ({ ok: false, reason: "ledger_down" }),
    });
    expect(first?.status).toBe(503);
    expect(settleCalls.n).toBe(1);

    const second = await handlePaidSessionRequest(paidRequest(), "rid-l1-b2", {
      rows: [btcRow()],
      store,
      forwarder: { forward: async () => new Response("ok") },
      idpFor: () => mockIdp(),
      paymentGate: gate,
      sessionSigningKey: SIGNING_KEY,
      onGrantCreated: async () => ({ ok: true }),
    });

    expect(second?.status).toBe(200);
    expect(settleCalls.n).toBe(1); // no second settle
    expect(second?.headers.get(SESSION_TOKEN_HEADER)).toBeTruthy();
  });

  it("fresh payload with verify isValid:false still 402 (no prior settle cache)", async () => {
    const settleCalls = { n: 0 };
    const gate = createCdpSessionPaymentGate({
      config,
      getServer: async () =>
        countingMockServer({ settleCalls, verifyValid: false }),
    });
    const res = await handlePaidSessionRequest(paidRequest(), "rid-l1-c", {
      rows: [btcRow()],
      store: new InMemorySessionStore(),
      forwarder: { forward: async () => new Response("ok") },
      idpFor: () => mockIdp(),
      paymentGate: gate,
      sessionSigningKey: SIGNING_KEY,
      onGrantCreated: async () => ({ ok: true }),
    });
    expect(res?.status).toBe(402);
    expect(settleCalls.n).toBe(0);
  });
});

describe("#76 L2 — enabled-but-misconfigured entitlement reporter fail-closed", () => {
  it("ENABLED=true without shared secret → reporter returns {ok:false}", async () => {
    const client = createEntitlementClientFromEnv(
      {
        X402_ENTITLEMENT_REPORT_ENABLED: "true",
        X402_ENTITLEMENT_INTAKE_URL:
          "https://origin.api.rynocrypto.com/v1/entitlement/cdp-settle",
        // deliberately omit X402_ENTITLEMENT_SHARED_SECRET
      },
      vi.fn(),
    );
    expect(client.isEnabled).toBe(false);

    const reporter = createSessionGrantEntitlementReporter({
      client,
      reportEnabled: true,
      network: NETWORK_BASE_SEPOLIA,
      payTo: PAY_TO,
      resourceUrlFor: () => MCP_URL,
    });
    const result = await reporter({
      settleRef: `tx:${TX}`,
      payer: `eip155:84532:${PAYER.toLowerCase()}`,
      slug: "btc-insights",
      kind: "mcp",
      price: "$0.01",
      jti: "jti-l2",
    });
    expect(result).toEqual({
      ok: false,
      reason: "entitlement_misconfigured",
    });
  });

  it("flag off still advisory-skips ({ok:true}) with disabled client", async () => {
    const reporter = createSessionGrantEntitlementReporter({
      client: createEntitlementClientFromEnv({}, vi.fn()),
      reportEnabled: false,
      network: NETWORK_BASE_SEPOLIA,
      payTo: PAY_TO,
      resourceUrlFor: () => MCP_URL,
    });
    expect(
      await reporter({
        settleRef: `tx:${TX}`,
        payer: `eip155:84532:${PAYER.toLowerCase()}`,
        slug: "btc-insights",
        kind: "mcp",
        price: "$0.01",
        jti: "jti-l2-off",
      }),
    ).toEqual({ ok: true });
  });
});
