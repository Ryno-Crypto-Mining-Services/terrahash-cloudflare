/**
 * AppSec VERIFY — PR #73 leads (HEAD 553f7a1).
 * Local vitest / mocked IdP+forwarder only. No staging, settle, or live Keycloak.
 */
import { beforeEach, describe, expect, it } from "vitest";
import type { PaidRouteRow } from "../src/paid-routes";
import type { UpstreamForwarder } from "../src/upstream/types";
import { paidMcpBtcInsightsEnabled } from "../src/env";
import { KeycloakClientCredentials } from "../src/idp/keycloak";
import { classifyMethod } from "../src/mcp-method";
import {
  findPaidRoute,
  withPaidRouteEnvOverrides,
} from "../src/paid-routes";
import {
  createChallengeOnlyPaymentGate,
  freeMethodCallerKey,
  handlePaidSessionRequest,
  resetFreeRateWindowForTests,
} from "../src/session-handler";
import { InMemorySessionStore } from "../src/session-store";
import {
  SESSION_TOKEN_HEADER,
  SIGNED_PAYMENT_HEADER,
} from "../src/upstream/headers";
import { RegistryGatewayForwarder } from "../src/upstream/registryGateway";

const SIGNING_KEY = "test-session-signing-key-not-a-secret-for-ci";

function btcRow(overrides: Partial<PaidRouteRow> = {}): PaidRouteRow {
  return {
    slug: "btc-insights",
    kind: "mcp",
    price: "$0.01",
    network: "eip155:84532",
    enabled: false,
    gatewayPath: "/registry/btc-insights/",
    sessionWindowSeconds: 3600,
    sessionCallCap: 100,
    sessionRateLimit: 10,
    requiredScope: "mcp-servers-restricted/btc-insights",
    ...overrides,
  };
}

function rpc(method: string): string {
  return JSON.stringify({ jsonrpc: "2.0", id: 1, method });
}

function overlayRows(): readonly PaidRouteRow[] {
  return withPaidRouteEnvOverrides([btcRow()], { enableBtcInsights: true });
}

describe("#73 L1 — free MCP methods skip session; mint + forward", () => {
  beforeEach(() => {
    resetFreeRateWindowForTests();
  });

  it("free set is intentional discovery/handshake only", () => {
    for (const method of [
      "initialize",
      "ping",
      "tools/list",
      "notifications/initialized",
    ]) {
      expect(classifyMethod(method, "mcp").kind).toBe("free");
    }
    expect(classifyMethod("tools/call", "mcp").kind).toBe("session_opening");
  });

  it("unpaid initialize on overlay-enabled btc-insights mints IdP and forwards", async () => {
    let idpCalls = 0;
    let forwarded = 0;
    let sawPayment: unknown;

    const idp = new KeycloakClientCredentials({
      tokenUrl: "http://127.0.0.1:9/token",
      kind: "mcp",
      scope: "mcp-servers-restricted/btc-insights",
      clientSecret: "dummy",
      fetchImpl: async () => {
        idpCalls += 1;
        return new Response(
          JSON.stringify({
            access_token: `kc-token-${idpCalls}`,
            expires_in: 300,
          }),
          { status: 200 },
        );
      },
    });

    const forwarder: UpstreamForwarder = {
      forward: async (ctx) => {
        forwarded += 1;
        sawPayment = ctx.payment;
        expect(ctx.idpAccessToken).toBe("kc-token-1");
        expect(ctx.gatewayPath).toBe("/registry/btc-insights/");
        expect(ctx.slug).toBe("btc-insights");
        return new Response("{}", { status: 200 });
      },
    };

    const res = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/btc-insights", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "initialize",
          Authorization: "Bearer attacker-token",
          [SESSION_TOKEN_HEADER]: "forged-layer-b",
        },
        body: rpc("initialize"),
      }),
      "rid-l1-free",
      {
        rows: overlayRows(),
        store: new InMemorySessionStore(),
        forwarder,
        idpFor: () => idp,
        paymentGate: createChallengeOnlyPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );

    expect(res?.status).toBe(200);
    expect(idpCalls).toBe(1);
    expect(forwarded).toBe(1);
    // Free path: no payment context attached to upstream forward.
    expect(sawPayment).toBeUndefined();
    // Free path never returns a Layer B session token.
    expect(res?.headers.get(SESSION_TOKEN_HEADER)).toBeNull();
  });

  it("RegistryGateway strips caller Authorization and attaches Worker Bearer", async () => {
    let upstreamAuth: string | null = null;
    let upstreamPayment: string | null = null;
    let upstreamCallerAuth: string | null = "sentinel";

    const forwarder = new RegistryGatewayForwarder({
      baseUrl: "http://127.0.0.1:9",
      paymentAud: "terrahash-registry-gateway",
      signingKey: "payment-context-signing-key-for-tests",
      fetchImpl: async (_url, init) => {
        const headers = new Headers(init?.headers);
        upstreamAuth = headers.get("Authorization");
        upstreamPayment = headers.get(SIGNED_PAYMENT_HEADER);
        upstreamCallerAuth = headers.get("x-api-key");
        return new Response("{}", { status: 200 });
      },
    });

    await forwarder.forward(
      {
        requestId: "rid-hdr",
        kind: "mcp",
        slug: "btc-insights",
        gatewayPath: "/registry/btc-insights/",
        idpAccessToken: "worker-minted-token",
        // free path: no payment
      },
      new Request("https://worker.test/v1/paid/mcp/btc-insights", {
        method: "POST",
        headers: {
          Authorization: "Bearer attacker-token",
          "x-api-key": "attacker-key",
          "content-type": "application/json",
        },
        body: rpc("initialize"),
      }),
    );

    expect(upstreamAuth).toBe("Bearer worker-minted-token");
    expect(upstreamPayment).toBeNull();
    expect(upstreamCallerAuth).toBeNull();
  });

  it("Keycloak client caches token across free calls in the same client", async () => {
    let tokenHttp = 0;
    const idp = new KeycloakClientCredentials({
      tokenUrl: "http://127.0.0.1:9/token",
      kind: "mcp",
      scope: "mcp-servers-restricted/btc-insights",
      clientSecret: "dummy",
      fetchImpl: async () => {
        tokenHttp += 1;
        return new Response(
          JSON.stringify({ access_token: "cached-kc", expires_in: 300 }),
          { status: 200 },
        );
      },
    });

    const deps = {
      rows: overlayRows(),
      store: new InMemorySessionStore(),
      forwarder: {
        forward: async () => new Response("{}", { status: 200 }),
      } satisfies UpstreamForwarder,
      idpFor: () => idp,
      paymentGate: createChallengeOnlyPaymentGate(),
      sessionSigningKey: SIGNING_KEY,
      freeRateLimitPerMinute: 60,
    };

    for (const method of ["initialize", "tools/list"]) {
      const res = await handlePaidSessionRequest(
        new Request("https://worker.test/v1/paid/mcp/btc-insights", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "Mcp-Method": method,
            "CF-Connecting-IP": "203.0.113.10",
          },
          body: rpc(method),
        }),
        `rid-cache-${method}`,
        deps,
      );
      expect(res?.status).toBe(200);
    }
    // Same KeycloakClientCredentials instance → one HTTP mint, then cache.
    expect(tokenHttp).toBe(1);
  });

  it("free methods are rate-limited per CF-Connecting-IP", async () => {
    const deps = {
      rows: overlayRows(),
      store: new InMemorySessionStore(),
      forwarder: {
        forward: async () => new Response("{}", { status: 200 }),
      } satisfies UpstreamForwarder,
      idpFor: () =>
        new KeycloakClientCredentials({
          tokenUrl: "http://127.0.0.1:9/token",
          kind: "mcp",
          scope: "mcp-servers-restricted/btc-insights",
          clientSecret: "dummy",
          fetchImpl: async () =>
            new Response(
              JSON.stringify({ access_token: "kc", expires_in: 300 }),
              { status: 200 },
            ),
        }),
      paymentGate: createChallengeOnlyPaymentGate(),
      sessionSigningKey: SIGNING_KEY,
      freeRateLimitPerMinute: 2,
    };

    const mk = (ip: string, n: number) =>
      handlePaidSessionRequest(
        new Request("https://worker.test/v1/paid/mcp/btc-insights", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "Mcp-Method": "ping",
            "CF-Connecting-IP": ip,
          },
          body: rpc("ping"),
        }),
        `rid-rl-${ip}-${n}`,
        deps,
      );

    expect((await mk("203.0.113.1", 1))?.status).toBe(200);
    expect((await mk("203.0.113.1", 2))?.status).toBe(200);
    expect((await mk("203.0.113.1", 3))?.status).toBe(429);
    // Distinct IP not starved.
    expect((await mk("203.0.113.2", 1))?.status).toBe(200);
    expect(freeMethodCallerKey(
      new Request("https://x", {
        headers: { "CF-Connecting-IP": "203.0.113.1" },
      }),
    )).toBe("ip:203.0.113.1");
  });

  it("session-opening unpaid uses challenge-only 402 after IdP (does not free-forward)", async () => {
    let forwarded = 0;
    let idpCalls = 0;
    const res = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/btc-insights", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
        },
        body: rpc("tools/call"),
      }),
      "rid-l1-open",
      {
        rows: overlayRows(),
        store: new InMemorySessionStore(),
        forwarder: {
          forward: async () => {
            forwarded += 1;
            return new Response("ok");
          },
        },
        idpFor: () =>
          new KeycloakClientCredentials({
            tokenUrl: "http://127.0.0.1:9/token",
            kind: "mcp",
            scope: "mcp-servers-restricted/btc-insights",
            clientSecret: "dummy",
            fetchImpl: async () => {
              idpCalls += 1;
              return new Response(
                JSON.stringify({ access_token: "kc", expires_in: 300 }),
                { status: 200 },
              );
            },
          }),
        paymentGate: createChallengeOnlyPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );
    expect(res?.status).toBe(402);
    expect(idpCalls).toBe(1);
    expect(forwarded).toBe(0);
    const body = (await res?.json()) as { error?: string };
    expect(body.error).toBe("payment_required");
  });
});

describe("#73 L2 — flag needs Sepolia + CDP; validator is wrangler-only", () => {
  it("production-shaped pin stays closed even when flag is true", () => {
    expect(
      paidMcpBtcInsightsEnabled({
        X402_PAID_MCP_BTC_INSIGHTS_ENABLED: "true",
        X402_SETTLE_MODE: "stub",
        X402_NETWORK: "eip155:8453",
      }),
    ).toBe(false);
    expect(
      paidMcpBtcInsightsEnabled({
        X402_PAID_MCP_BTC_INSIGHTS_ENABLED: "true",
        X402_SETTLE_MODE: "cdp",
        X402_NETWORK: "eip155:8453",
      }),
    ).toBe(false);
    expect(
      paidMcpBtcInsightsEnabled({
        X402_PAID_MCP_BTC_INSIGHTS_ENABLED: "true",
        X402_SETTLE_MODE: "stub",
        X402_NETWORK: "eip155:84532",
      }),
    ).toBe(false);
  });

  it("staging Sepolia + CDP + flag opens overlay", () => {
    expect(
      paidMcpBtcInsightsEnabled({
        X402_PAID_MCP_BTC_INSIGHTS_ENABLED: "true",
        X402_SETTLE_MODE: "cdp",
        X402_NETWORK: "eip155:84532",
      }),
    ).toBe(true);
    const rows = withPaidRouteEnvOverrides([btcRow()], {
      enableBtcInsights: true,
    });
    expect(findPaidRoute(rows, "mcp", "btc-insights")?.enabled).toBe(true);
  });

  it("residual: flag+cdp+sepolia is not a Worker-name identity (documented)", () => {
    // A production Worker whose dashboard vars were forced to staging shape
    // would still open. No X402_DEPLOYMENT_TIER / worker-name binding exists.
    // validate-x402-config.mjs only reads wrangler.json — not live bindings.
    expect(
      paidMcpBtcInsightsEnabled({
        X402_PAID_MCP_BTC_INSIGHTS_ENABLED: "true",
        X402_SETTLE_MODE: "cdp",
        X402_NETWORK: "eip155:84532",
        SERVICE_NAME: "x402-gateway",
      }),
    ).toBe(true);
  });
});
