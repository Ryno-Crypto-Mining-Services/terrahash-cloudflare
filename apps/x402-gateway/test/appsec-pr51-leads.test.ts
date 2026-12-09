/**
 * AppSec VERIFY — PR #51 leads + #50 L4 confirmation.
 * Local vitest / dummy only. No live Cloudflare, settle, registry, Keycloak.
 */
import { describe, expect, it, beforeEach } from "vitest";
import {
  createHeaderMockPaymentGate,
  freeMethodCallerKey,
  handlePaidSessionRequest,
  resetFreeRateWindowForTests,
  freeCallerWindowCountForTests,
} from "../src/session-handler";
import { InMemorySessionStore } from "../src/session-store";
import { classifyMethod } from "../src/mcp-method";
import {
  buildSignedPaymentHeader,
  createJtiReplayGuard,
  verifySignedPaymentHeader,
} from "../src/upstream/headers";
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

describe("#50 L4 — notifications/* must not free-forward", () => {
  it("only notifications/initialized is free; others are session_continuing", () => {
    expect(classifyMethod("notifications/initialized", "mcp").kind).toBe(
      "free",
    );
    expect(classifyMethod("notifications/cancelled", "mcp").kind).toBe(
      "session_continuing",
    );
    expect(classifyMethod("notifications/progress", "mcp").kind).toBe(
      "session_continuing",
    );
    expect(classifyMethod("notifications/anything", "mcp").kind).toBe(
      "session_continuing",
    );
  });

  it("unpaid notifications/anything and notifications/cancelled → 402", async () => {
    const deps = {
      rows: [enabledRow()],
      store: new InMemorySessionStore(),
      forwarder: mockForwarder(() => new Response("forwarded")),
      idpFor: () => mockIdp(),
      paymentGate: createHeaderMockPaymentGate(),
      sessionSigningKey: SIGNING_KEY,
    };

    for (const method of [
      "notifications/anything",
      "notifications/cancelled",
      "notifications/progress",
    ]) {
      const res = await handlePaidSessionRequest(
        new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "Mcp-Method": method,
          },
          body: rpc(method),
        }),
        `rid-${method}`,
        deps,
      );
      expect(res?.status).toBe(402);
      expect(await res?.text()).not.toContain("forwarded");
    }
  });
});

describe("#51 L1 — freeMethodCallerKey must not use CF-Ray", () => {
  beforeEach(() => {
    resetFreeRateWindowForTests();
  });

  it("keys on CF-Connecting-IP when present", () => {
    const req = new Request("https://worker.test/", {
      headers: {
        "CF-Connecting-IP": "203.0.113.50",
        "CF-Ray": "ray-unique-1",
      },
    });
    expect(freeMethodCallerKey(req)).toBe("ip:203.0.113.50");
  });

  it("does not create a per-request CF-Ray bucket (shared unknown)", () => {
    const a = new Request("https://worker.test/", {
      headers: { "CF-Ray": "aaaaaaaaaaaaaaaa" },
    });
    const b = new Request("https://worker.test/", {
      headers: { "CF-Ray": "bbbbbbbbbbbbbbbb" },
    });
    expect(freeMethodCallerKey(a)).toBe("unknown");
    expect(freeMethodCallerKey(b)).toBe("unknown");
    expect(freeMethodCallerKey(a)).toBe(freeMethodCallerKey(b));
  });

  it("freeRateLimitPerMinute=2: 3+ free POSTs with distinct CF-Ray and no IP → 429", async () => {
    const deps = {
      rows: [enabledRow()],
      store: new InMemorySessionStore(),
      forwarder: mockForwarder(),
      idpFor: () => mockIdp(),
      paymentGate: createHeaderMockPaymentGate(),
      sessionSigningKey: SIGNING_KEY,
      freeRateLimitPerMinute: 2,
    };

    const call = (ray: string) =>
      handlePaidSessionRequest(
        new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "Mcp-Method": "initialize",
            "CF-Ray": ray,
          },
          body: rpc("initialize"),
        }),
        "rid-l1",
        deps,
      );

    expect((await call("ray-1"))?.status).toBe(200);
    expect((await call("ray-2"))?.status).toBe(200);
    expect((await call("ray-3"))?.status).toBe(429);
  });
});

describe("#51 L2 — freeWindowsByCaller eviction", () => {
  beforeEach(() => {
    resetFreeRateWindowForTests();
  });

  it("evicts idle caller windows so rotating IPs do not unbounded-grow the map", async () => {
    let now = 1_700_000_000_000;
    const deps = {
      rows: [enabledRow()],
      store: new InMemorySessionStore(),
      forwarder: mockForwarder(),
      idpFor: () => mockIdp(),
      paymentGate: createHeaderMockPaymentGate(),
      sessionSigningKey: SIGNING_KEY,
      freeRateLimitPerMinute: 60,
      nowMs: () => now,
    };

    for (let i = 0; i < 50; i += 1) {
      const res = await handlePaidSessionRequest(
        new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "Mcp-Method": "initialize",
            "CF-Connecting-IP": `203.0.113.${i}`,
          },
          body: rpc("initialize"),
        }),
        `rid-l2-${i}`,
        deps,
      );
      expect(res?.status).toBe(200);
    }
    expect(freeCallerWindowCountForTests()).toBe(50);

    // Advance past the 60s free window so all timestamps prune, then hit one
    // more caller — stale empty buckets must be evicted.
    now += 61_000;
    const after = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "initialize",
          "CF-Connecting-IP": "198.51.100.1",
        },
        body: rpc("initialize"),
      }),
      "rid-l2-after",
      deps,
    );
    expect(after?.status).toBe(200);
    expect(freeCallerWindowCountForTests()).toBe(1);
  });
});

describe("#51 L3 — payment header session_exp + jti replay", () => {
  it("rejects past session_exp", async () => {
    const raw = await buildSignedPaymentHeader({
      slug: "dummy-fixture",
      payer: "eip155:84532:0xabc",
      settleRef: "tx:ab",
      sessionExp: 1_700_000_000,
      aud: AUD,
      signingKey: PAYMENT_KEY,
    });
    expect(
      await verifySignedPaymentHeader(raw, PAYMENT_KEY, AUD, {
        nowSec: 1_700_000_100,
      }),
    ).toBeNull();
  });

  it("accepts unexpired header once; second verify with same jti fails replay", async () => {
    const raw = await buildSignedPaymentHeader({
      slug: "dummy-fixture",
      payer: "eip155:84532:0xabc",
      settleRef: "tx:ab",
      sessionExp: 1_700_000_600,
      aud: AUD,
      signingKey: PAYMENT_KEY,
    });
    const guard = createJtiReplayGuard();
    const first = await verifySignedPaymentHeader(raw, PAYMENT_KEY, AUD, {
      nowSec: 1_700_000_100,
      acceptJti: (jti) => guard.accept(jti),
    });
    expect(first).not.toBeNull();
    expect(
      await verifySignedPaymentHeader(raw, PAYMENT_KEY, AUD, {
        nowSec: 1_700_000_100,
        acceptJti: (jti) => guard.accept(jti),
      }),
    ).toBeNull();
  });
});
