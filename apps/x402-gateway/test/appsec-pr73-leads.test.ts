/**
 * AppSec VERIFY — PR #73 leads (HEAD 57cefbe).
 * Local vitest / mocked IdP+forwarder only. No staging, settle, or live Keycloak.
 *
 * Worker entrypoint (index.ts flag→overlay, allowFreeForward, challenge-only gate)
 * is covered by Cloudflare SELF.fetch in `paid-mcp-btc-insights.test.ts` (merged
 * with #73): tools/call → 402 after IdP; initialize → local JSON zero IdP/registry.
 * This file locks session-handler / env unit behavior; do not duplicate SELF here.
 */
import { beforeEach, describe, expect, it } from "vitest";
import type { PaidRouteRow } from "../src/paid-routes";
import type { UpstreamForwarder } from "../src/upstream/types";
import { paidMcpBtcInsightsEnabled } from "../src/env";
import { KeycloakClientCredentials } from "../src/idp/keycloak";
import { classifyMethod } from "../src/mcp-method";
import { findPaidRoute, withPaidRouteEnvOverrides } from "../src/paid-routes";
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
    sessionCallCap: 10,
    sessionRateLimit: 10,
    requiredScope: "mcp-servers-restricted/btc-insights",
    allowedTools: [
      "fixture_tool",
      "get_network_overview",
      "get_network_hashrate",
    ],
    ...overrides,
  };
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

function overlayRows(): readonly PaidRouteRow[] {
  return withPaidRouteEnvOverrides([btcRow()], { enableBtcInsights: true });
}

function mockIdp(onCall?: () => void): KeycloakClientCredentials {
  return new KeycloakClientCredentials({
    tokenUrl: "http://127.0.0.1:9/token",
    kind: "mcp",
    scope: "mcp-servers-restricted/btc-insights",
    clientSecret: "dummy",
    fetchImpl: async () => {
      onCall?.();
      return new Response(
        JSON.stringify({ access_token: "kc-token", expires_in: 300 }),
        { status: 200 },
      );
    },
  });
}

type SessionHandlerDeps = Parameters<typeof handlePaidSessionRequest>[2];
type SessionHandlerIdp = SessionHandlerDeps["idpFor"];

/**
 * Staging overlay deps: challenge-only + free forward closed.
 * index.ts wiring (`allowFreeForward: !enableBtcInsights`) is asserted via
 * SELF.fetch in paid-mcp-btc-insights.test.ts — keep this helper unit-level.
 */
function overlayMintSmokeDeps(
  extras: Partial<{
    idpFor: SessionHandlerIdp;
    forwarder: UpstreamForwarder;
  }> = {},
): SessionHandlerDeps {
  return {
    rows: overlayRows(),
    store: new InMemorySessionStore(),
    forwarder: extras.forwarder ?? {
      forward: async () => new Response("ok"),
    },
    idpFor: extras.idpFor ?? (() => mockIdp()),
    paymentGate: createChallengeOnlyPaymentGate(),
    sessionSigningKey: SIGNING_KEY,
    allowFreeForward: false,
  };
}

describe("#73 L1 — overlay closes free MCP (no IdP/registry)", () => {
  beforeEach(() => {
    resetFreeRateWindowForTests();
  });

  it("free set remains discovery classification (product default)", () => {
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

  it("allowFreeForward=false: initialize/tools/list/ping → local JSON; zero IdP; zero forward", async () => {
    let idpCalls = 0;
    let forwarded = 0;
    const deps = overlayMintSmokeDeps({
      idpFor: () =>
        mockIdp(() => {
          idpCalls += 1;
        }),
      forwarder: {
        forward: async () => {
          forwarded += 1;
          return new Response("{}", { status: 200 });
        },
      },
    });

    for (const method of ["initialize", "tools/list", "ping"]) {
      const res = await handlePaidSessionRequest(
        new Request("https://worker.test/v1/paid/mcp/btc-insights", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "Mcp-Method": method,
          },
          body: rpc(method),
        }),
        `rid-closed-${method}`,
        deps,
      );
      expect(res?.status).toBe(200);
      expect(res?.headers.get("content-type") ?? "").toContain(
        "application/json",
      );
    }
    expect(idpCalls).toBe(0);
    expect(forwarded).toBe(0);
  });

  it("default allowFreeForward (armed sale): unpaid initialize still mints+forwards", async () => {
    let idpCalls = 0;
    let forwarded = 0;
    const res = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/btc-insights", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "initialize",
        },
        body: rpc("initialize"),
      }),
      "rid-armed-free",
      {
        rows: [btcRow({ enabled: true })],
        store: new InMemorySessionStore(),
        forwarder: {
          forward: async (ctx) => {
            forwarded += 1;
            expect(ctx.payment).toBeUndefined();
            expect(ctx.idpAccessToken).toBe("kc-token");
            return new Response("{}", { status: 200 });
          },
        },
        idpFor: () =>
          mockIdp(() => {
            idpCalls += 1;
          }),
        paymentGate: createChallengeOnlyPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
        // omit allowFreeForward → default true
      },
    );
    expect(res?.status).toBe(200);
    expect(idpCalls).toBe(1);
    expect(forwarded).toBe(1);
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

  it("armed free path still rate-limits per CF-Connecting-IP", async () => {
    const deps = {
      rows: [btcRow({ enabled: true })],
      store: new InMemorySessionStore(),
      forwarder: {
        forward: async () => new Response("{}", { status: 200 }),
      } satisfies UpstreamForwarder,
      idpFor: () => mockIdp(),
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
    expect((await mk("203.0.113.2", 1))?.status).toBe(200);
    expect(
      freeMethodCallerKey(
        new Request("https://x", {
          headers: { "CF-Connecting-IP": "203.0.113.1" },
        }),
      ),
    ).toBe("ip:203.0.113.1");
  });

  it("overlay session-opening: IdP then challenge-only 402; no upstream", async () => {
    let forwarded = 0;
    let idpCalls = 0;
    const res = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/btc-insights", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "get_network_overview", arguments: {} },
        }),
      }),
      "rid-l1-open",
      overlayMintSmokeDeps({
        idpFor: () =>
          mockIdp(() => {
            idpCalls += 1;
          }),
        forwarder: {
          forward: async () => {
            forwarded += 1;
            return new Response("ok");
          },
        },
      }),
    );
    expect(res?.status).toBe(402);
    expect(idpCalls).toBe(1);
    expect(forwarded).toBe(0);
    const body = (await res?.json()) as { error?: string };
    expect(body.error).toBe("payment_required");
  });
});

describe("#73 L2 — flag needs CDP + (Sepolia | mainnet+opt-in); validator is wrangler-only", () => {
  it("stub / mainnet-without-opt-in stays closed even when flag is true", () => {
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

  it("mainnet + MAINNET_OPT_IN + CDP + flag opens overlay", () => {
    expect(
      paidMcpBtcInsightsEnabled({
        X402_PAID_MCP_BTC_INSIGHTS_ENABLED: "true",
        X402_SETTLE_MODE: "cdp",
        X402_NETWORK: "eip155:8453",
        X402_MAINNET_OPT_IN: "true",
      }),
    ).toBe(true);
  });

  it("BLOCKING RESIDUAL: SERVICE_NAME does not bind staging identity", () => {
    // Not a regression lock of "safe". Documents an open AppSec L2 residual:
    // enablement is flag∧CDP∧(Sepolia|mainnet+opt-in) — SERVICE_NAME ignored.
    // Binding to X402_DEPLOYMENT_TIER or worker identity needs a runtime change
    // (out of this tests-only PR). Stub / mainnet-without-opt-in stay closed above.
    // validate-x402-config.mjs only reads wrangler.json — not live bindings.
    const stagingShape = {
      X402_PAID_MCP_BTC_INSIGHTS_ENABLED: "true",
      X402_SETTLE_MODE: "cdp",
      X402_NETWORK: "eip155:84532",
    } as const;
    const withoutName = paidMcpBtcInsightsEnabled(stagingShape);
    const withProdWorkerName = paidMcpBtcInsightsEnabled({
      ...stagingShape,
      SERVICE_NAME: "x402-gateway",
    });
    // Residual proof: SERVICE_NAME is unused — identical to unset.
    expect(withProdWorkerName).toBe(withoutName);
    expect(
      withProdWorkerName,
      "RESIDUAL (not expected-safe): staging-shaped vars still enable under SERVICE_NAME=x402-gateway",
    ).toBe(true);
  });
});
