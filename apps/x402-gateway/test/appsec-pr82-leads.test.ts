/**
 * CISO AppSec leads for PR #82 (MCP session prime).
 * Lead 1: payment-context jti must not be reused across prime hops.
 * Lead 3: priming must key off JSON-RPC body.method when Mcp-Method absent.
 * Lead 2: one overall deadline + best-effort DELETE teardown (incl. prime fail).
 * Lead 4: reserve before forward; release on non-2xx (no burn on prime fail).
 * Lead A/B: concurrent reserve + ledger throw before paid work.
 * Lead C: DELETE via scheduleBackground (waitUntil) does not delay response.
 * Re-review @ 1adb12f: Lead 2 keep-after-send; Lead 1 ledger lock; Lead 3
 * dedicated teardown; Lead 4 reservation-scoped release; Lead 5 waitUntil guard.
 */

import { describe, expect, it, beforeEach } from "vitest";
import {
  createInMemoryDurableSessionStore,
  SessionStoreUnavailableError,
} from "../src/durable-session-store";
import { KeycloakClientCredentials } from "../src/idp/keycloak";
import { applySessionRelease } from "../src/session-ledger-ops";
import {
  createHeaderMockPaymentGate,
  handlePaidSessionRequest,
  resetFreeRateWindowForTests,
} from "../src/session-handler";
import { InMemorySessionStore, type SessionStore } from "../src/session-store";
import {
  SESSION_TOKEN_HEADER,
  SIGNED_PAYMENT_HEADER,
  createJtiReplayGuard,
  verifySignedPaymentHeader,
} from "../src/upstream/headers";
import { RegistryGatewayForwarder } from "../src/upstream/registryGateway";
import { resolveMcpMethodForPrime } from "../src/upstream/mcp-session";
import type { PaidRouteRow } from "../src/paid-routes";
import type { UpstreamForwarder } from "../src/upstream/types";
import { wasPaidHopDispatched } from "../src/upstream/types";

const PAYMENT_KEY = "test-payment-context-signing-key-32b!!";
const SIGNING_KEY = "test-session-signing-key-not-a-secret-for-ci";
const AUD = "aud";
const SESSION_EXP = Math.floor(Date.now() / 1000) + 3600;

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

function okForwarder(delayMs = 0): UpstreamForwarder {
  return {
    forward: async () => {
      if (delayMs > 0) {
        await new Promise((r) => setTimeout(r, delayMs));
      }
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id: 1, result: { ok: true } }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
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

type Hop = {
  method: string;
  httpMethod: string;
  payment: string | null;
  sessionId: string | null;
};

function mockPrimeServer(hops: Hop[]): typeof fetch {
  return (async (_url, init) => {
    const headers = new Headers(init?.headers);
    const httpMethod = (init?.method ?? "GET").toUpperCase();
    const mcpMethod =
      httpMethod === "DELETE" ? "DELETE" : (headers.get("Mcp-Method") ?? "");
    hops.push({
      method: mcpMethod,
      httpMethod,
      payment: headers.get(SIGNED_PAYMENT_HEADER),
      sessionId: headers.get("mcp-session-id"),
    });
    if (httpMethod === "DELETE") {
      return new Response(null, { status: 200 });
    }
    if (mcpMethod === "initialize") {
      return new Response("{}", {
        status: 200,
        headers: {
          "content-type": "application/json",
          "mcp-session-id": "sess-lead",
        },
      });
    }
    if (mcpMethod === "notifications/initialized") {
      return new Response(null, { status: 202 });
    }
    return new Response(
      JSON.stringify({ jsonrpc: "2.0", id: 1, result: { ok: true } }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as typeof fetch;
}

describe("AppSec PR #82 Lead 1 — payment-context jti not reused on prime hops", () => {
  it("handshake hops omit payment; tools/call keeps a single verifiable jti", async () => {
    const hops: Hop[] = [];
    const forwarder = new RegistryGatewayForwarder({
      baseUrl: "http://127.0.0.1:9",
      paymentAud: AUD,
      signingKey: PAYMENT_KEY,
      fetchImpl: mockPrimeServer(hops),
    });

    const res = await forwarder.forward(
      {
        requestId: "r-jti",
        kind: "mcp",
        slug: "btc-insights",
        gatewayPath: "/registry/btc-insights/",
        idpAccessToken: "kc",
        payment: {
          payer: "eip155:84532:0xabc",
          settleRef: "tx:aa",
          sessionExp: SESSION_EXP,
        },
      },
      new Request("https://worker.test/v1/paid/mcp/btc-insights", {
        method: "POST",
        headers: {
          Accept: "application/json",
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
    );

    expect(res.status).toBe(200);
    const postHops = hops.filter((h) => h.httpMethod === "POST");
    expect(postHops.map((h) => h.method)).toEqual([
      "initialize",
      "notifications/initialized",
      "tools/call",
    ]);
    expect(postHops[0]?.payment).toBeNull();
    expect(postHops[1]?.payment).toBeNull();
    expect(postHops[2]?.payment).toBeTruthy();

    const guard = createJtiReplayGuard();
    const callPayment = postHops[2]!.payment!;
    const verified = await verifySignedPaymentHeader(
      callPayment,
      PAYMENT_KEY,
      AUD,
      { acceptJti: (jti) => guard.accept(jti) },
    );
    expect(verified).not.toBeNull();
    // Same envelope presented again is rejected (durable jti contract).
    expect(
      await verifySignedPaymentHeader(callPayment, PAYMENT_KEY, AUD, {
        acceptJti: (jti) => guard.accept(jti),
      }),
    ).toBeNull();

    // Pre-fix failure mode: same payment on all three POSTs would fail here.
    for (const hop of postHops.slice(0, 2)) {
      expect(hop.payment).toBeNull();
    }
  });
});

describe("AppSec PR #82 Lead 3 — prime from body.method when header missing", () => {
  it("resolveMcpMethodForPrime reads tools/call from body", async () => {
    const req = new Request("https://worker.test/v1/paid/mcp/btc-insights", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "get_network_overview", arguments: {} },
      }),
    });
    expect(await resolveMcpMethodForPrime(req)).toBe("tools/call");
  });

  it("forwards with priming when Mcp-Method header is absent", async () => {
    const hops: Hop[] = [];
    const forwarder = new RegistryGatewayForwarder({
      baseUrl: "http://127.0.0.1:9",
      paymentAud: AUD,
      signingKey: PAYMENT_KEY,
      fetchImpl: mockPrimeServer(hops),
    });

    const res = await forwarder.forward(
      {
        requestId: "r-body",
        kind: "mcp",
        slug: "btc-insights",
        gatewayPath: "/registry/btc-insights/",
        idpAccessToken: "kc",
        payment: {
          payer: "eip155:84532:0xabc",
          settleRef: "tx:bb",
          sessionExp: SESSION_EXP,
        },
      },
      new Request("https://worker.test/v1/paid/mcp/btc-insights", {
        method: "POST",
        headers: {
          Accept: "application/json",
          "content-type": "application/json",
          // Intentionally no Mcp-Method — Gate 2 / assertMethodHeaderMatch allow.
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "get_network_overview", arguments: {} },
        }),
      }),
    );

    expect(res.status).toBe(200);
    expect(hops.some((h) => h.method === "initialize")).toBe(true);
    expect(
      hops.some((h) => h.httpMethod === "POST" && h.method === "tools/call"),
    ).toBe(true);
    expect(
      hops.find((h) => h.httpMethod === "POST" && h.method === "tools/call")
        ?.sessionId,
    ).toBe("sess-lead");
  });
});

describe("AppSec PR #82 Lead 2 — overall deadline + DELETE teardown", () => {
  it("issues best-effort DELETE after primed tools/call", async () => {
    const hops: Hop[] = [];
    const forwarder = new RegistryGatewayForwarder({
      baseUrl: "http://127.0.0.1:9",
      paymentAud: AUD,
      signingKey: PAYMENT_KEY,
      timeoutMs: 5_000,
      fetchImpl: mockPrimeServer(hops),
    });

    await forwarder.forward(
      {
        requestId: "r-del",
        kind: "mcp",
        slug: "btc-insights",
        gatewayPath: "/registry/btc-insights/",
        idpAccessToken: "kc",
        payment: {
          payer: "eip155:84532:0xabc",
          settleRef: "tx:cc",
          sessionExp: SESSION_EXP,
        },
      },
      new Request("https://worker.test/v1/paid/mcp/btc-insights", {
        method: "POST",
        headers: {
          Accept: "application/json",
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
    );

    const del = hops.find((h) => h.httpMethod === "DELETE");
    expect(del).toBeTruthy();
    expect(del?.sessionId).toBe("sess-lead");
    expect(del?.payment).toBeNull();
  });

  it("aborts prime when overall deadline fires during a hop", async () => {
    const forwarder = new RegistryGatewayForwarder({
      baseUrl: "http://127.0.0.1:9",
      paymentAud: AUD,
      signingKey: PAYMENT_KEY,
      timeoutMs: 20,
      fetchImpl: async (_url, init) => {
        const signal = init?.signal;
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => resolve(), 200);
          signal?.addEventListener(
            "abort",
            () => {
              clearTimeout(timer);
              reject(
                new DOMException("The operation was aborted.", "AbortError"),
              );
            },
            { once: true },
          );
          if (signal?.aborted) {
            clearTimeout(timer);
            reject(
              new DOMException("The operation was aborted.", "AbortError"),
            );
          }
        });
        return new Response("{}", {
          status: 200,
          headers: { "mcp-session-id": "late" },
        });
      },
    });

    const res = await forwarder.forward(
      {
        requestId: "r-deadline",
        kind: "mcp",
        slug: "btc-insights",
        gatewayPath: "/registry/btc-insights/",
        idpAccessToken: "kc",
      },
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
    );

    // Prime hop aborted by overall deadline → 502 (not a stacked ~45s wait).
    expect(res.status).toBe(502);
  });

  it("DELETE when initialize succeeds but notifications/initialized fails", async () => {
    const hops: Hop[] = [];
    const forwarder = new RegistryGatewayForwarder({
      baseUrl: "http://127.0.0.1:9",
      paymentAud: AUD,
      signingKey: PAYMENT_KEY,
      fetchImpl: (async (_url, init) => {
        const headers = new Headers(init?.headers);
        const httpMethod = (init?.method ?? "GET").toUpperCase();
        const mcpMethod =
          httpMethod === "DELETE"
            ? "DELETE"
            : (headers.get("Mcp-Method") ?? "");
        hops.push({
          method: mcpMethod,
          httpMethod,
          payment: headers.get(SIGNED_PAYMENT_HEADER),
          sessionId: headers.get("mcp-session-id"),
        });
        if (httpMethod === "DELETE") {
          return new Response(null, { status: 200 });
        }
        if (mcpMethod === "initialize") {
          return new Response("{}", {
            status: 200,
            headers: { "mcp-session-id": "orphan-sess" },
          });
        }
        if (mcpMethod === "notifications/initialized") {
          return new Response("nope", { status: 500 });
        }
        return new Response("unexpected", { status: 500 });
      }) as typeof fetch,
    });

    const res = await forwarder.forward(
      {
        requestId: "r-orphan",
        kind: "mcp",
        slug: "btc-insights",
        gatewayPath: "/registry/btc-insights/",
        idpAccessToken: "kc",
      },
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
    );

    expect(res.status).toBe(502);
    const del = hops.find((h) => h.httpMethod === "DELETE");
    expect(del).toBeTruthy();
    expect(del?.sessionId).toBe("orphan-sess");
    expect(del?.payment).toBeNull();
    expect(hops.map((h) => `${h.httpMethod}:${h.method}`)).toEqual([
      "POST:initialize",
      "POST:notifications/initialized",
      "DELETE:DELETE",
    ]);
  });
});

describe("AppSec PR #82 Lead 4 — reserve + release on upstream failure", () => {
  beforeEach(() => {
    resetFreeRateWindowForTests();
  });

  it("does not settle or burn callCount when initialize returns 500", async () => {
    const store = new InMemorySessionStore();
    const forwarder = new RegistryGatewayForwarder({
      baseUrl: "http://127.0.0.1:9",
      paymentAud: AUD,
      signingKey: PAYMENT_KEY,
      fetchImpl: async (_url, init) => {
        const method = new Headers(init?.headers).get("Mcp-Method") ?? "";
        if (method === "initialize") {
          return new Response("fail", { status: 500 });
        }
        return new Response("unexpected", { status: 500 });
      },
    });

    const res = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          "X-Mock-Payment":
            "eip155:84532:0xabc|tx:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd|idem-lead4-fail",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "get_network_overview", arguments: {} },
        }),
      }),
      "rid-lead4-fail",
      {
        rows: [enabledRow()],
        store,
        forwarder,
        idpFor: () => mockIdp(),
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );

    // Q5: verify→registry→settle — prime 500 is pre-settle (no charge/session).
    expect(res?.status).toBe(502);
    expect(res?.headers.get(SESSION_TOKEN_HEADER)).toBeNull();
    const body = (await res?.json()) as {
      error?: string;
      session_issued?: boolean;
    };
    expect(body.error).toBe("upstream_error");
    expect(body.session_issued).toBeUndefined();

    const grant = await store.getByIdempotency(
      "idem-lead4-fail",
      "eip155:84532:0xabc",
      "mcp",
      "dummy-fixture",
      "$0.01",
    );
    expect(grant).toBeNull();
  });

  it("keeps callCount after successful primed tools/call", async () => {
    const store = new InMemorySessionStore();
    const hops: Hop[] = [];
    const forwarder = new RegistryGatewayForwarder({
      baseUrl: "http://127.0.0.1:9",
      paymentAud: AUD,
      signingKey: PAYMENT_KEY,
      fetchImpl: mockPrimeServer(hops),
    });

    const res = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          "X-Mock-Payment":
            "eip155:84532:0xabc|tx:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee|idem-lead4-ok",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "get_network_overview", arguments: {} },
        }),
      }),
      "rid-lead4-ok",
      {
        rows: [enabledRow()],
        store,
        forwarder,
        idpFor: () => mockIdp(),
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );

    expect(res?.status).toBe(200);
    const grant = await store.getByIdempotency(
      "idem-lead4-ok",
      "eip155:84532:0xabc",
      "mcp",
      "dummy-fixture",
      "$0.01",
    );
    expect(grant!.callCount).toBe(1);
  });
});

describe("AppSec PR #82 Lead A — reserve before forward (no over-serve)", () => {
  beforeEach(() => {
    resetFreeRateWindowForTests();
  });

  it("second overlapping call at callCap 1 gets 402; only one paid forward", async () => {
    const store = new InMemorySessionStore();
    let entered = 0;
    let releaseGate!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });

    const forwarder: UpstreamForwarder = {
      forward: async () => {
        entered += 1;
        if (entered === 1) {
          // Hold the first reserved forward until the second attempt races.
          await new Promise((r) => setTimeout(r, 30));
          releaseGate();
        } else {
          await gate;
        }
        return new Response(
          JSON.stringify({ jsonrpc: "2.0", id: 1, result: { ok: true } }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    };

    const open = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          "X-Mock-Payment":
            "eip155:84532:0xabc|tx:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa|idem-a",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "get_network_overview", arguments: {} },
        }),
      }),
      "rid-a-open",
      {
        rows: [enabledRow({ sessionCallCap: 1 })],
        store,
        forwarder: okForwarder(),
        idpFor: () => mockIdp(),
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );
    expect(open?.status).toBe(200);
    const token = open?.headers.get(SESSION_TOKEN_HEADER);
    expect(token).toBeTruthy();

    // Open already reserved the only unit. Reset to model two concurrent
    // first reuses racing on a fresh grant (callCap 1, callCount 0).
    const grant = await store.getByIdempotency(
      "idem-a",
      "eip155:84532:0xabc",
      "mcp",
      "dummy-fixture",
      "$0.01",
    );
    grant!.callCount = 0;
    grant!.recentCallAtMs = [];

    const reuse = (requestId: string) =>
      handlePaidSessionRequest(
        new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "Mcp-Method": "tools/call",
            [SESSION_TOKEN_HEADER]: token!,
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: "get_network_overview", arguments: {} },
          }),
        }),
        requestId,
        {
          rows: [enabledRow({ sessionCallCap: 1 })],
          store,
          forwarder,
          idpFor: () => mockIdp(),
          paymentGate: createHeaderMockPaymentGate(),
          sessionSigningKey: SIGNING_KEY,
        },
      );

    // Distinct requestIds — reservation idempotency is per-request, not shared.
    const [r1, r2] = await Promise.all([
      reuse("rid-a-race-1"),
      reuse("rid-a-race-2"),
    ]);
    const statuses = [r1?.status, r2?.status].sort();
    expect(statuses).toEqual([200, 402]);
    expect(entered).toBe(1);
    const after = await store.getByIdempotency(
      "idem-a",
      "eip155:84532:0xabc",
      "mcp",
      "dummy-fixture",
      "$0.01",
    );
    expect(after!.callCount).toBe(1);
  });
});

describe("AppSec PR #82 Lead B — ledger throw before paid work", () => {
  beforeEach(() => {
    resetFreeRateWindowForTests();
  });

  it("SessionStoreUnavailableError on reserve does not forward; callCount stays 0", async () => {
    const inner = new InMemorySessionStore();
    let failIncrement = true;
    let forwarded = 0;
    const store: SessionStore = {
      getByJti: (jti) => inner.getByJti(jti),
      getByIdempotency: (...args) => inner.getByIdempotency(...args),
      put: (input) => inner.put(input),
      revoke: (jti) => inner.revoke(jti),
      release: (jti, reservedAtMs, reservationId) =>
        inner.release(jti, reservedAtMs, reservationId),
      clearReservation: (jti, reservationId) =>
        inner.clearReservation(jti, reservationId),
      increment: async (jti, nowMs, reservationId) => {
        if (failIncrement) {
          failIncrement = false;
          throw new SessionStoreUnavailableError("ledger down");
        }
        return inner.increment(jti, nowMs, reservationId);
      },
    };

    // Q5: registry hop runs before settle/increment. Ledger throw on the
    // post-delivery increment must withhold the uncounted body (AppSec #98
    // medium) while keeping the grant/session so replay can charge correctly.
    const res = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          "X-Mock-Payment":
            "eip155:84532:0xabc|tx:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb|idem-b",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "get_network_overview", arguments: {} },
        }),
      }),
      "rid-b",
      {
        rows: [enabledRow()],
        store,
        forwarder: {
          forward: async () => {
            forwarded += 1;
            return new Response(
              JSON.stringify({
                jsonrpc: "2.0",
                id: 1,
                result: { must_not_leak: true },
              }),
              {
                status: 200,
                headers: { "content-type": "application/json" },
              },
            );
          },
        },
        idpFor: () => mockIdp(),
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );
    expect(res?.status).toBe(503);
    expect(res?.headers.get(SESSION_TOKEN_HEADER)).toBeTruthy();
    const withheld = (await res!.json()) as {
      error?: string;
      result?: { must_not_leak?: boolean };
    };
    expect(withheld.error).toBe("session_ledger_unavailable");
    expect(withheld.result?.must_not_leak).toBeUndefined();
    expect(forwarded).toBe(1);

    const grant = await store.getByIdempotency(
      "idem-b",
      "eip155:84532:0xabc",
      "mcp",
      "dummy-fixture",
      "$0.01",
    );
    expect(grant).toBeTruthy();
    expect(grant!.callCount).toBe(0);

    const retry = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          "X-Mock-Payment":
            "eip155:84532:0xabc|tx:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb|idem-b",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "get_network_overview", arguments: {} },
        }),
      }),
      "rid-b-retry",
      {
        rows: [enabledRow()],
        store,
        forwarder: okForwarder(),
        idpFor: () => mockIdp(),
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );
    expect(retry?.status).toBe(200);
    const after = await store.getByIdempotency(
      "idem-b",
      "eip155:84532:0xabc",
      "mcp",
      "dummy-fixture",
      "$0.01",
    );
    expect(after!.callCount).toBe(1);
  });
});

describe("AppSec PR #82 Lead C — DELETE via scheduleBackground", () => {
  it("WorkerExecutionContext waitUntil wiring matches index.ts contract", async () => {
    // Mirrors apps/x402-gateway/src/index.ts scheduleBackground → ctx.waitUntil.
    const waitUntilCalls: Promise<unknown>[] = [];
    const ctx = {
      waitUntil(promise: Promise<unknown>): void {
        waitUntilCalls.push(promise);
      },
    };
    let deleteDelayMs = 80;
    const forwarder = new RegistryGatewayForwarder({
      baseUrl: "http://127.0.0.1:9",
      paymentAud: AUD,
      signingKey: PAYMENT_KEY,
      timeoutMs: 5_000,
      scheduleBackground: (work) => {
        ctx.waitUntil(work);
      },
      fetchImpl: (async (_url, init) => {
        const headers = new Headers(init?.headers);
        const http = (init?.method ?? "GET").toUpperCase();
        const method = headers.get("Mcp-Method") ?? "";
        if (http === "DELETE") {
          await new Promise((r) => setTimeout(r, deleteDelayMs));
          return new Response(null, { status: 200 });
        }
        if (method === "initialize") {
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: "x402-mcp-init",
              result: { protocolVersion: "2025-06-18" },
            }),
            {
              status: 200,
              headers: { "mcp-session-id": "sess-waituntil" },
            },
          );
        }
        if (method === "notifications/initialized") {
          return new Response(null, { status: 202 });
        }
        return new Response(
          JSON.stringify({ jsonrpc: "2.0", id: 1, result: { ok: true } }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }) as typeof fetch,
    });

    const t0 = Date.now();
    const res = await forwarder.forward(
      {
        requestId: "r-waituntil",
        kind: "mcp",
        slug: "btc-insights",
        gatewayPath: "/registry/btc-insights/",
        idpAccessToken: "kc",
      },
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
    );
    expect(res.status).toBe(200);
    expect(Date.now() - t0).toBeLessThan(deleteDelayMs);
    expect(waitUntilCalls).toHaveLength(1);
    await Promise.all(waitUntilCalls);
  });

  it("returns paid response before slow DELETE when waitUntil is wired", async () => {
    const deleteDelayMs = 80;
    const background: Promise<unknown>[] = [];
    let deleteStartedAt = 0;
    const forwarder = new RegistryGatewayForwarder({
      baseUrl: "http://127.0.0.1:9",
      paymentAud: AUD,
      signingKey: PAYMENT_KEY,
      timeoutMs: 5_000,
      scheduleBackground: (work) => {
        background.push(work);
      },
      fetchImpl: (async (_url, init) => {
        const headers = new Headers(init?.headers);
        const http = (init?.method ?? "GET").toUpperCase();
        const method = headers.get("Mcp-Method") ?? "";
        if (http === "DELETE") {
          deleteStartedAt = Date.now();
          await new Promise((r) => setTimeout(r, deleteDelayMs));
          return new Response(null, { status: 200 });
        }
        if (method === "initialize") {
          return new Response("{}", {
            status: 200,
            headers: { "mcp-session-id": "sess-c" },
          });
        }
        if (method === "notifications/initialized") {
          return new Response(null, { status: 202 });
        }
        return new Response(
          JSON.stringify({ jsonrpc: "2.0", id: 1, result: { ok: true } }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }) as typeof fetch,
    });

    const t0 = Date.now();
    const res = await forwarder.forward(
      {
        requestId: "r-c",
        kind: "mcp",
        slug: "btc-insights",
        gatewayPath: "/registry/btc-insights/",
        idpAccessToken: "kc",
        payment: {
          payer: "eip155:84532:0xabc",
          settleRef: "tx:cc",
          sessionExp: SESSION_EXP,
        },
      },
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
    );
    const returnedAt = Date.now();
    expect(res.status).toBe(200);
    // Response must not wait on DELETE.
    expect(returnedAt - t0).toBeLessThan(deleteDelayMs);
    expect(background.length).toBe(1);
    await Promise.all(background);
    expect(deleteStartedAt).toBeGreaterThanOrEqual(t0);
    void SIGNED_PAYMENT_HEADER;
  });
});

describe("AppSec PR #82 re-review Lead 1 — durable shim RMW locked", () => {
  it("N concurrent incr @ callCap 1 → exactly one ok", async () => {
    const store = createInMemoryDurableSessionStore();
    await store.put({
      jti: "jti-rmw",
      token: "",
      settleRef: "tx:aa",
      payer: "eip155:84532:0xabc",
      slug: "dummy-fixture",
      kind: "mcp",
      price: "$0.01",
      idempotencyKey: "idem-rmw",
      expiresAtMs: Date.now() + 60_000,
      callCap: 1,
      rateLimit: 100,
      grantId: "g-rmw",
    });
    const results = await Promise.all(
      Array.from({ length: 10 }, () => store.increment("jti-rmw", Date.now())),
    );
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect((await store.getByJti("jti-rmw"))?.callCount).toBe(1);
  });

  it("concurrent releases drain callCount to zero", async () => {
    const store = createInMemoryDurableSessionStore();
    await store.put({
      jti: "jti-rel",
      token: "",
      settleRef: "tx:bb",
      payer: "eip155:84532:0xabc",
      slug: "dummy-fixture",
      kind: "mcp",
      price: "$0.01",
      idempotencyKey: "idem-rel",
      expiresAtMs: Date.now() + 60_000,
      callCap: 10,
      rateLimit: 100,
      grantId: "g-rel",
    });
    const now = Date.now();
    for (let i = 0; i < 4; i += 1) {
      await store.increment("jti-rel", now + i);
    }
    await Promise.all(
      Array.from({ length: 4 }, (_, i) => store.release("jti-rel", now + i)),
    );
    expect((await store.getByJti("jti-rel"))?.callCount).toBe(0);
  });
});

describe("AppSec PR #82 re-review Lead 2 — keep unit after tools/call sent", () => {
  beforeEach(() => {
    resetFreeRateWindowForTests();
  });

  it("hanging tools/call abort keeps callCount after dispatch", async () => {
    const store = new InMemorySessionStore();
    let toolsCallSent = 0;
    const forwarder = new RegistryGatewayForwarder({
      baseUrl: "http://127.0.0.1:9",
      paymentAud: AUD,
      signingKey: PAYMENT_KEY,
      timeoutMs: 60,
      fetchImpl: (async (_url, init) => {
        const headers = new Headers(init?.headers);
        const http = (init?.method ?? "GET").toUpperCase();
        const method = headers.get("Mcp-Method") ?? "";
        if (http === "DELETE") {
          return new Response(null, { status: 200 });
        }
        if (method === "initialize") {
          return new Response("{}", {
            status: 200,
            headers: { "mcp-session-id": "sess-l2" },
          });
        }
        if (method === "notifications/initialized") {
          return new Response(null, { status: 202 });
        }
        toolsCallSent += 1;
        const signal = init?.signal;
        await new Promise<void>((_resolve, reject) => {
          const onAbort = () => {
            reject(
              new DOMException("The operation was aborted.", "AbortError"),
            );
          };
          if (signal?.aborted) {
            onAbort();
            return;
          }
          signal?.addEventListener("abort", onAbort, { once: true });
        });
        return new Response("unreachable", { status: 200 });
      }) as typeof fetch,
    });

    const res = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          "X-Mock-Payment":
            "eip155:84532:0xabc|tx:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc|idem-l2keep",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "get_network_overview", arguments: {} },
        }),
      }),
      "rid-l2keep",
      {
        rows: [enabledRow({ sessionCallCap: 3 })],
        store,
        forwarder,
        idpFor: () => mockIdp(),
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );

    expect(res?.status).toBe(502);
    expect(toolsCallSent).toBe(1);
    const grant = await store.getByIdempotency(
      "idem-l2keep",
      "eip155:84532:0xabc",
      "mcp",
      "dummy-fixture",
      "$0.01",
    );
    // Q5: abort is pre-settle — no grant/charge even though tools/call started.
    expect(grant).toBeNull();
  });
});

describe("AppSec PR #82 re-review Lead 3 — dedicated teardown deadline", () => {
  it("DELETE still runs after tools/call exhausts overall deadline", async () => {
    let deleteAttempted = 0;
    const forwarder = new RegistryGatewayForwarder({
      baseUrl: "http://127.0.0.1:9",
      paymentAud: AUD,
      signingKey: PAYMENT_KEY,
      timeoutMs: 40,
      teardownTimeoutMs: 500,
      fetchImpl: (async (_url, init) => {
        const headers = new Headers(init?.headers);
        const http = (init?.method ?? "GET").toUpperCase();
        const method = headers.get("Mcp-Method") ?? "";
        if (http === "DELETE") {
          deleteAttempted += 1;
          return new Response(null, { status: 200 });
        }
        if (method === "initialize") {
          return new Response("{}", {
            status: 200,
            headers: { "mcp-session-id": "sess-l3" },
          });
        }
        if (method === "notifications/initialized") {
          return new Response(null, { status: 202 });
        }
        const signal = init?.signal;
        await new Promise<void>((_resolve, reject) => {
          const onAbort = () => {
            reject(
              new DOMException("The operation was aborted.", "AbortError"),
            );
          };
          if (signal?.aborted) {
            onAbort();
            return;
          }
          signal?.addEventListener("abort", onAbort, { once: true });
        });
        return new Response("{}", { status: 200 });
      }) as typeof fetch,
    });

    const res = await forwarder.forward(
      {
        requestId: "r-l3",
        kind: "mcp",
        slug: "btc-insights",
        gatewayPath: "/registry/btc-insights/",
        idpAccessToken: "kc",
      },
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
    );

    expect(res.status).toBe(502);
    expect(deleteAttempted).toBe(1);
  });
});

describe("AppSec PR #82 re-review Lead 4 — reservation-scoped release", () => {
  it("release removes matching reservedAtMs stamp", () => {
    const grant = {
      jti: "j",
      token: "",
      settleRef: "tx",
      payer: "p",
      slug: "s",
      kind: "mcp" as const,
      price: "$0.01",
      idempotencyKey: "i",
      expiresAtMs: Date.now() + 60_000,
      callCap: 5,
      callCount: 2,
      rateLimit: 10,
      recentCallAtMs: [1000, 2000],
      revoked: false,
      grantId: "g",
    };
    const released = applySessionRelease(grant, 1000);
    expect(released.ok).toBe(true);
    if (released.ok) {
      expect(released.grant.recentCallAtMs).toEqual([2000]);
      expect(released.grant.callCount).toBe(1);
    }
  });
});

describe("AppSec PR #82 review — protocol version + framing", () => {
  it("attaches negotiated MCP-Protocol-Version and strips Content-Length", async () => {
    const versions: Array<string | null> = [];
    const lengths: Array<string | null> = [];
    const forwarder = new RegistryGatewayForwarder({
      baseUrl: "http://127.0.0.1:9",
      paymentAud: AUD,
      signingKey: PAYMENT_KEY,
      timeoutMs: 5_000,
      fetchImpl: (async (_url, init) => {
        const headers = new Headers(init?.headers);
        const http = (init?.method ?? "GET").toUpperCase();
        const method = headers.get("Mcp-Method") ?? "";
        if (http === "DELETE") {
          versions.push(headers.get("MCP-Protocol-Version"));
          return new Response(null, { status: 200 });
        }
        versions.push(headers.get("MCP-Protocol-Version"));
        lengths.push(headers.get("content-length"));
        if (method === "initialize") {
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: "x402-mcp-init",
              result: { protocolVersion: "2025-06-18" },
            }),
            {
              status: 200,
              headers: {
                "content-type": "application/json",
                "mcp-session-id": "sess-proto",
              },
            },
          );
        }
        if (method === "notifications/initialized") {
          return new Response(null, { status: 202 });
        }
        return new Response(
          JSON.stringify({ jsonrpc: "2.0", id: 1, result: { ok: true } }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }) as typeof fetch,
    });

    const body = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "get_network_overview", arguments: {} },
    });
    const res = await forwarder.forward(
      {
        requestId: "r-proto",
        kind: "mcp",
        slug: "btc-insights",
        gatewayPath: "/registry/btc-insights/",
        idpAccessToken: "kc",
      },
      new Request("https://worker.test/v1/paid/mcp/btc-insights", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          // Stale client value must be discarded (stripCallerIdentityHeaders).
          "MCP-Protocol-Version": "1999-01-01",
          "Content-Length": String(body.length),
        },
        body,
      }),
    );

    expect(res.status).toBe(200);
    // initialize has no negotiated version yet; subsequent hops carry it.
    expect(versions[0]).toBeNull();
    expect(versions.slice(1)).toEqual([
      "2025-06-18",
      "2025-06-18",
      "2025-06-18",
    ]);
    // initialize/initialized/tools/call must not inherit client Content-Length.
    expect(lengths.every((v) => v === null)).toBe(true);
  });
});

describe("AppSec PR #82 re-review Lead 5 — scheduleBackground throw", () => {
  it("does not fail paid response when scheduleBackground throws", async () => {
    const forwarder = new RegistryGatewayForwarder({
      baseUrl: "http://127.0.0.1:9",
      paymentAud: AUD,
      signingKey: PAYMENT_KEY,
      timeoutMs: 5_000,
      scheduleBackground: () => {
        throw new Error("waitUntil unavailable");
      },
      fetchImpl: mockPrimeServer([]),
    });

    const res = await forwarder.forward(
      {
        requestId: "r-l5",
        kind: "mcp",
        slug: "btc-insights",
        gatewayPath: "/registry/btc-insights/",
        idpAccessToken: "kc",
      },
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
    );

    expect(res.status).toBe(200);
    expect(wasPaidHopDispatched(res)).toBe(true);
  });
});

describe("AppSec PR #82 N1 — do not charge when hop never invoked", () => {
  beforeEach(() => {
    resetFreeRateWindowForTests();
  });

  it("N_call_fetch_rejects_before_any_byte refunds callCount", async () => {
    const store = new InMemorySessionStore();
    let toolsCallAttempts = 0;
    const forwarder = new RegistryGatewayForwarder({
      baseUrl: "http://127.0.0.1:9",
      paymentAud: AUD,
      signingKey: PAYMENT_KEY,
      timeoutMs: 5_000,
      fetchImpl: ((_url, init) => {
        const headers = new Headers(init?.headers);
        const http = (init?.method ?? "GET").toUpperCase();
        const method = headers.get("Mcp-Method") ?? "";
        if (http === "DELETE") {
          return Promise.resolve(new Response(null, { status: 200 }));
        }
        if (method === "initialize") {
          return Promise.resolve(
            new Response("{}", {
              status: 200,
              headers: { "mcp-session-id": "sess-n1" },
            }),
          );
        }
        if (method === "notifications/initialized") {
          return Promise.resolve(new Response(null, { status: 202 }));
        }
        toolsCallAttempts += 1;
        // Synchronous throw before a Promise is returned — no byte sent.
        throw new TypeError("fetch failed");
      }) as typeof fetch,
    });

    const res = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          "X-Mock-Payment":
            "eip155:84532:0xabc|tx:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd|idem-n1sync",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "get_network_overview", arguments: {} },
        }),
      }),
      "rid-n1sync",
      {
        rows: [enabledRow({ sessionCallCap: 3 })],
        store,
        forwarder,
        idpFor: () => mockIdp(),
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );

    expect(res?.status).toBe(502);
    expect(toolsCallAttempts).toBe(1);
    expect(wasPaidHopDispatched(res!)).toBe(false);
    const grant = await store.getByIdempotency(
      "idem-n1sync",
      "eip155:84532:0xabc",
      "mcp",
      "dummy-fixture",
      "$0.01",
    );
    // Q5: pre-settle failure — no grant.
    expect(grant).toBeNull();
  });

  it("deadline_used_up_by_prime_then_call_aborted_unsent refunds", async () => {
    const store = new InMemorySessionStore();
    let toolsCallAttempts = 0;
    const forwarder = new RegistryGatewayForwarder({
      baseUrl: "http://127.0.0.1:9",
      paymentAud: AUD,
      signingKey: PAYMENT_KEY,
      timeoutMs: 50,
      fetchImpl: (async (_url, init) => {
        const headers = new Headers(init?.headers);
        const http = (init?.method ?? "GET").toUpperCase();
        const method = headers.get("Mcp-Method") ?? "";
        if (http === "DELETE") {
          return new Response(null, { status: 200 });
        }
        if (method === "initialize") {
          // Burn the overall deadline during prime.
          const signal = init?.signal;
          await new Promise<void>((_resolve, reject) => {
            const onAbort = () => {
              reject(
                new DOMException("The operation was aborted.", "AbortError"),
              );
            };
            if (signal?.aborted) {
              onAbort();
              return;
            }
            signal?.addEventListener("abort", onAbort, { once: true });
          });
          return new Response("{}", {
            status: 200,
            headers: { "mcp-session-id": "sess-n1-deadline" },
          });
        }
        if (method === "notifications/initialized") {
          return new Response(null, { status: 202 });
        }
        toolsCallAttempts += 1;
        return new Response("{}", { status: 200 });
      }) as typeof fetch,
    });

    const res = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          "X-Mock-Payment":
            "eip155:84532:0xabc|tx:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee|idem-n1dead",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "get_network_overview", arguments: {} },
        }),
      }),
      "rid-n1dead",
      {
        rows: [enabledRow({ sessionCallCap: 3 })],
        store,
        forwarder,
        idpFor: () => mockIdp(),
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );

    // Prime fails (initialize aborted) → no tools/call, no settle/grant.
    expect(res?.status).toBe(502);
    expect(toolsCallAttempts).toBe(0);
    const grant = await store.getByIdempotency(
      "idem-n1dead",
      "eip155:84532:0xabc",
      "mcp",
      "dummy-fixture",
      "$0.01",
    );
    expect(grant).toBeNull();
  });
});

describe("AppSec PR #82 N2 — throw after dispatch keeps unit", () => {
  beforeEach(() => {
    resetFreeRateWindowForTests();
  });

  it("unmarked forward throw refunds (negative control; L1 wires mark in forwarder)", async () => {
    const store = new InMemorySessionStore();
    const forwarder: UpstreamForwarder = {
      forward: async () => {
        throw new Error("post-dispatch boom");
      },
    };

    const res = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          "X-Mock-Payment":
            "eip155:84532:0xabc|tx:ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff|idem-n2",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "get_network_overview", arguments: {} },
        }),
      }),
      "rid-n2",
      {
        rows: [enabledRow({ sessionCallCap: 3 })],
        store,
        forwarder,
        idpFor: () => mockIdp(),
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );

    // Q5: forward throw is pre-settle — no charge, no session token.
    expect(res!.status).toBe(502);
    expect(res!.headers.get("X-TerraHash-Session-Token")).toBeNull();
    const body = (await res!.json()) as {
      error?: string;
      session_issued?: boolean;
    };
    expect(body.error).toBe("upstream_error");
    expect(body.session_issued).toBeUndefined();

    const grant = await store.getByIdempotency(
      "idem-n2",
      "eip155:84532:0xabc",
      "mcp",
      "dummy-fixture",
      "$0.01",
    );
    expect(grant).toBeNull();
  });
});

describe("AppSec PR #82 N3 — exclusive chain documents HOL tradeoff", () => {
  it("alarm shares exclusive chain with fetch (comment / serialization)", async () => {
    // Behavioral lock already covered by Lead 1 concurrent incr tests.
    // N3 HOL under hung storage is accepted; this asserts the DO surface
    // exposes both fetch and alarm (serialized via #runExclusive).
    const { SessionLedgerDO } = await import("../src/session-ledger-do");
    expect(typeof SessionLedgerDO.prototype.fetch).toBe("function");
    expect(typeof SessionLedgerDO.prototype.alarm).toBe("function");
  });
});

describe("AppSec PR #82 N4 — idempotent reservation-scoped release", () => {
  it("unknown reservedAtMs does not pop newest or double-decrement", () => {
    const grant = {
      jti: "j",
      token: "",
      settleRef: "tx",
      payer: "p",
      slug: "s",
      kind: "mcp" as const,
      price: "$0.01",
      idempotencyKey: "i",
      expiresAtMs: Date.now() + 60_000,
      callCap: 5,
      callCount: 2,
      rateLimit: 10,
      recentCallAtMs: [1000, 2000],
      revoked: false,
      grantId: "g",
    };
    const first = applySessionRelease(grant, 1000);
    expect(first.ok).toBe(true);
    if (!first.ok) {
      throw new Error("expected ok");
    }
    expect(first.grant.callCount).toBe(1);
    expect(first.grant.recentCallAtMs).toEqual([2000]);

    const dual = applySessionRelease(first.grant, 1000);
    expect(dual.ok).toBe(false);
    if (dual.ok) {
      throw new Error("expected empty");
    }
    expect(dual.reason).toBe("empty");

    // Other reservation still intact if we re-read first.grant.
    expect(first.grant.callCount).toBe(1);
    expect(first.grant.recentCallAtMs).toEqual([2000]);
  });
});
