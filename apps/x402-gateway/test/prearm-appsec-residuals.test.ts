/**
 * Pre-arm AppSec residuals (#50 L1/L2/L3/L5/L6) — local vitest / dummy only.
 * No live Cloudflare, settle, registry, Keycloak, or DNS.
 * Free-method buckets key on CF-Connecting-IP only (not CF-Ray); see
 * appsec-pr51-leads.test.ts for #51 L1/L2/L3.
 */
import { describe, expect, it, beforeEach } from "vitest";
import worker, { resetKeycloakClientCacheForTests } from "../src/index";
import type { WorkerEnv } from "../src/env";
import { verifyLayerBJwt } from "../src/layer-b-jwt";
import {
  createHeaderMockPaymentGate,
  handlePaidSessionRequest,
  resetFreeRateWindowForTests,
} from "../src/session-handler";
import { InMemorySessionStore } from "../src/session-store";
import {
  buildSignedPaymentHeader,
  buildUnsignedPaymentHeaderForTests,
  stripCallerIdentityHeaders,
  verifySignedPaymentHeader,
  SIGNED_PAYMENT_HEADER,
  SESSION_TOKEN_HEADER,
} from "../src/upstream/headers";
import { RegistryGatewayForwarder } from "../src/upstream/registryGateway";
import { KeycloakClientCredentials } from "../src/idp/keycloak";
import type { PaidRouteRow } from "../src/paid-routes";
import type { UpstreamForwarder } from "../src/upstream/types";

const SIGNING_KEY = "test-session-signing-key-not-a-secret-for-ci";
const PAYMENT_KEY = "test-payment-context-key";
const AUD = "terrahash-registry-gateway";

function enabledRow(overrides: Partial<PaidRouteRow> = {}): PaidRouteRow {
  return {
    slug: "dummy-fixture",
    kind: "mcp",
    price: "$0.01",
    network: "eip155:84532",
    enabled: true,
    gatewayPath: "/dummy-fixture",
    sessionWindowSeconds: 600,
    sessionCallCap: 5,
    sessionRateLimit: 10,
    requiredScope: "mcp-servers-restricted/dummy-fixture",
    allowedTools: [
      "fixture_tool",
      "get_network_overview",
      "get_network_hashrate",
    ],
    ...overrides,
  };
}

function mockIdp(): KeycloakClientCredentials {
  return new KeycloakClientCredentials({
    tokenUrl: "http://127.0.0.1:9/token",
    kind: "mcp",
    scope: "mcp-servers-restricted/dummy-fixture",
    clientSecret: "dummy",
    fetchImpl: async () =>
      new Response(
        JSON.stringify({ access_token: "kc-token", expires_in: 300 }),
        { status: 200 },
      ),
  });
}

function mockForwarder(
  handler: (ctx: unknown, req: Request) => Promise<Response> | Response = () =>
    new Response("{}", { status: 200 }),
): UpstreamForwarder {
  return { forward: async (ctx, req) => handler(ctx, req) };
}

function rpc(method: string): string {
  if (method === "tools/call") {
    return JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params: { name: "fixture_tool", arguments: {} },
    });
  }
  return JSON.stringify({ jsonrpc: "2.0", id: 1, method });
}

describe("L1 — payment-context signing key fail-closed", () => {
  beforeEach(() => {
    resetKeycloakClientCacheForTests();
  });

  it("buildSignedPaymentHeader refuses empty signing key", async () => {
    await expect(
      buildSignedPaymentHeader({
        slug: "dummy-fixture",
        payer: "eip155:84532:0xabc",
        settleRef: "tx:ab",
        sessionExp: 1_700_000_600,
        aud: AUD,
        signingKey: "",
      }),
    ).rejects.toThrow(/payment_context_signing_key_required/);
  });

  it("unsigned-test only via named test helper; verify rejects it", async () => {
    const unsigned = await buildUnsignedPaymentHeaderForTests({
      slug: "dummy-fixture",
      payer: "eip155:84532:0xabc",
      settleRef: "tx:ab",
      sessionExp: 1_700_000_600,
      aud: AUD,
    });
    expect(JSON.parse(unsigned).sig).toBe("unsigned-test");
    expect(
      await verifySignedPaymentHeader(unsigned, PAYMENT_KEY, AUD, {
        nowSec: 1_700_000_000,
      }),
    ).toBeNull();
  });

  it("RegistryGatewayForwarder requires signing key at construct", () => {
    expect(
      () =>
        new RegistryGatewayForwarder({
          baseUrl: "http://127.0.0.1:9",
          paymentAud: AUD,
          signingKey: "",
        }),
    ).toThrow(/X402_PAYMENT_CONTEXT_SIGNING_KEY/);
  });

  it("forward path never emits unsigned-test when key present", async () => {
    let paymentHeader = "";
    const forwarder = new RegistryGatewayForwarder({
      baseUrl: "http://127.0.0.1:9",
      paymentAud: AUD,
      signingKey: PAYMENT_KEY,
      fetchImpl: async (_url, init) => {
        paymentHeader =
          new Headers(init?.headers).get(SIGNED_PAYMENT_HEADER) ?? "";
        return new Response("{}", { status: 200 });
      },
    });
    await forwarder.forward(
      {
        requestId: "r",
        kind: "mcp",
        slug: "dummy-fixture",
        gatewayPath: "/dummy-fixture",
        idpAccessToken: "kc",
        payment: {
          payer: "eip155:84532:0xabc",
          settleRef: "tx:aa",
          sessionExp: 1_700_000_000,
        },
      },
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        body: "{}",
      }),
    );
    const parsed = JSON.parse(paymentHeader) as { sig: string };
    expect(parsed.sig).not.toBe("unsigned-test");
    expect(parsed.sig.length).toBeGreaterThan(10);
  });

  it("worker arming omits paid path when payment signing key missing", async () => {
    const env = {
      X402_SETTLE_MODE: "cdp",
      REGISTRY_GATEWAY_BASE_URL: "http://127.0.0.1:9",
      KEYCLOAK_TOKEN_URL: "http://127.0.0.1:9/token",
      X402_SESSION_SIGNING_KEY: SIGNING_KEY,
      // intentionally omit X402_PAYMENT_CONTEXT_SIGNING_KEY
    } as WorkerEnv;
    const res = await worker.fetch(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: rpc("tools/call"),
      }),
      env,
    );
    expect(res.status).toBe(404);
  });
});

describe("L2 — HMAC verify via crypto.subtle.verify", () => {
  it("accepts valid MAC and rejects wrong key / tampered payload", async () => {
    const raw = await buildSignedPaymentHeader({
      slug: "dummy-fixture",
      payer: "eip155:84532:0xabc",
      settleRef: "tx:ab",
      sessionExp: 1_700_000_600,
      aud: AUD,
      signingKey: PAYMENT_KEY,
    });
    const at = { nowSec: 1_700_000_100 };
    expect(
      await verifySignedPaymentHeader(raw, PAYMENT_KEY, AUD, at),
    ).not.toBeNull();
    expect(
      await verifySignedPaymentHeader(raw, "wrong-key", AUD, at),
    ).toBeNull();

    const tampered = JSON.parse(raw) as Record<string, unknown>;
    tampered.payer = "eip155:84532:0xevil";
    expect(
      await verifySignedPaymentHeader(
        JSON.stringify(tampered),
        PAYMENT_KEY,
        AUD,
        at,
      ),
    ).toBeNull();
  });
});

describe("L3 — residual identity header strip", () => {
  it("strips Proxy-Authorization, X-User-Id, X-Scope", () => {
    const source = new Headers({
      "Content-Type": "application/json",
      "Proxy-Authorization": "Basic YWRtaW46eA==",
      "X-User-Id": "attacker",
      "X-Scope": "admin",
      Accept: "application/json",
    });
    const stripped = stripCallerIdentityHeaders(source);
    expect(stripped.get("proxy-authorization")).toBeNull();
    expect(stripped.get("x-user-id")).toBeNull();
    expect(stripped.get("x-scope")).toBeNull();
    expect(stripped.get("content-type")).toBe("application/json");
    expect(stripped.get("accept")).toBe("application/json");
  });
});

describe("L5 — per-caller free-method rate limit", () => {
  beforeEach(() => {
    resetFreeRateWindowForTests();
  });

  it("rate-limits one caller without starving another", async () => {
    const deps = {
      rows: [enabledRow()],
      store: new InMemorySessionStore(),
      forwarder: mockForwarder(),
      idpFor: () => mockIdp(),
      paymentGate: createHeaderMockPaymentGate(),
      sessionSigningKey: SIGNING_KEY,
      freeRateLimitPerMinute: 2,
    };

    const call = (ip: string) =>
      handlePaidSessionRequest(
        new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "Mcp-Method": "initialize",
            "CF-Connecting-IP": ip,
          },
          body: rpc("initialize"),
        }),
        "rid-free",
        deps,
      );

    expect((await call("203.0.113.10"))?.status).toBe(200);
    expect((await call("203.0.113.10"))?.status).toBe(200);
    expect((await call("203.0.113.10"))?.status).toBe(429);
    // Distinct caller still allowed under its own window.
    expect((await call("203.0.113.20"))?.status).toBe(200);
  });
});

describe("L6 — idempotency bound to price", () => {
  it("same payer+idem across prices does not reuse grant", async () => {
    const store = new InMemorySessionStore();
    const payment =
      "eip155:84532:0xabc|tx:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa|idem-price";

    const open = async (price: string) =>
      handlePaidSessionRequest(
        new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "Mcp-Method": "tools/call",
            "X-Mock-Payment": payment,
          },
          body: rpc("tools/call"),
        }),
        "rid-price",
        {
          rows: [enabledRow({ price })],
          store,
          forwarder: mockForwarder(),
          idpFor: () => mockIdp(),
          paymentGate: createHeaderMockPaymentGate(),
          sessionSigningKey: SIGNING_KEY,
        },
      );

    const cheap = await open("$0.01");
    expect(cheap?.status).toBe(200);
    const cheapToken = cheap?.headers.get(SESSION_TOKEN_HEADER);
    expect(cheapToken).toBeTruthy();

    const dear = await open("$0.02");
    expect(dear?.status).toBe(200);
    const dearToken = dear?.headers.get(SESSION_TOKEN_HEADER);
    expect(dearToken).toBeTruthy();
    expect(dearToken).not.toBe(cheapToken);

    // Same price replay still reuses the matching grant (same jti; JWT may
    // re-sign with a fresh iat within the same second boundary).
    const replay = await open("$0.01");
    expect(replay?.status).toBe(200);
    const replayToken = replay?.headers.get(SESSION_TOKEN_HEADER);
    expect(replayToken).toBeTruthy();
    const cheapClaims = await verifyLayerBJwt(cheapToken!, SIGNING_KEY, {
      kind: "mcp",
      slug: "dummy-fixture",
      price: "$0.01",
    });
    const replayClaims = await verifyLayerBJwt(replayToken!, SIGNING_KEY, {
      kind: "mcp",
      slug: "dummy-fixture",
      price: "$0.01",
    });
    expect(cheapClaims.ok).toBe(true);
    expect(replayClaims.ok).toBe(true);
    if (cheapClaims.ok && replayClaims.ok) {
      expect(replayClaims.claims.jti).toBe(cheapClaims.claims.jti);
      expect(replayClaims.claims.price).toBe("$0.01");
    }
  });
});
