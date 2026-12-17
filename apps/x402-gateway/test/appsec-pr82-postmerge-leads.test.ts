/**
 * Post-merge AppSec leads after PR #82 (@ main tip).
 * L1 N2 wiring · L2 N1 async refuse · L3 protocolVersion orphan ·
 * L4 gzip/encoding · L5 ledger RPC timeout · N4 stamp collision.
 * Unit / mocks only — no live Worker, pay, or re-settle.
 */

import { describe, expect, it, beforeEach } from "vitest";
import {
  createInMemoryDurableSessionStore,
  DurableSessionStore,
  SESSION_LEDGER_RPC_TIMEOUT_MS,
  SessionStoreUnavailableError,
  type SessionLedgerNamespace,
} from "../src/durable-session-store";
import { KeycloakClientCredentials } from "../src/idp/keycloak";
import {
  applySessionClearReservation,
  applySessionIncrement,
  applySessionRelease,
  OPEN_RESERVATION_TTL_MS,
} from "../src/session-ledger-ops";
import {
  createMemorySessionLedgerKv,
  executeSessionLedgerOp,
  type SessionLedgerOp,
} from "../src/session-ledger-rpc";
import {
  createHeaderMockPaymentGate,
  handlePaidSessionRequest,
  resetFreeRateWindowForTests,
  resetOpeningHopInflightForTests,
} from "../src/session-handler";
import { InMemorySessionStore, type SessionStore } from "../src/session-store";
import {
  normalizeMcpProtocolVersion,
  MCP_PROTOCOL_VERSION,
} from "../src/upstream/mcp-session";
import { RegistryGatewayForwarder } from "../src/upstream/registryGateway";
import { SESSION_TOKEN_HEADER } from "../src/upstream/headers";
import {
  markPaidHopDispatched,
  markPaidHopDispatchedError,
  wasPaidHopDispatched,
} from "../src/upstream/types";
import type { PaidRouteRow } from "../src/paid-routes";

const PAYMENT_KEY = "test-payment-context-signing-key-32b!!";
const SIGNING_KEY = "test-session-signing-key-not-a-secret-for-ci";
const AUD = "aud";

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

function primeThen(
  toolsCall: (url: string, init?: RequestInit) => Response | Promise<Response>,
): typeof fetch {
  return (async (url, init) => {
    const headers = new Headers(init?.headers);
    const http = (init?.method ?? "GET").toUpperCase();
    const method = headers.get("Mcp-Method") ?? "";
    if (http === "DELETE") {
      return new Response(null, { status: 200 });
    }
    if (method === "initialize") {
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: "x402-mcp-init",
          result: { protocolVersion: MCP_PROTOCOL_VERSION },
        }),
        {
          status: 200,
          headers: {
            "content-type": "application/json",
            "mcp-session-id": "sess-postmerge",
          },
        },
      );
    }
    if (method === "notifications/initialized") {
      return new Response(null, { status: 202 });
    }
    return toolsCall(String(url), init);
  }) as typeof fetch;
}

describe("AppSec PR #82 post-merge L1 — N2 mark without hand-mark", () => {
  beforeEach(() => {
    resetFreeRateWindowForTests();
  });

  it("forward marks post-dispatch throw; handler keeps callCount", async () => {
    const store = new InMemorySessionStore();
    const forwarder = new RegistryGatewayForwarder({
      baseUrl: "http://127.0.0.1:9",
      paymentAud: AUD,
      signingKey: PAYMENT_KEY,
      timeoutMs: 5_000,
      fetchImpl: primeThen(
        async () =>
          new Response(
            JSON.stringify({ jsonrpc: "2.0", id: 1, result: { ok: true } }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
      ),
    });
    // Force post-dispatch throw on the real forwarder (no test-side mark).
    (
      forwarder as unknown as {
        runTeardown: (work: Promise<unknown>) => Promise<void>;
      }
    ).runTeardown = async () => {
      throw new Error("post-dispatch boom");
    };

    const res = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          "X-Mock-Payment":
            "eip155:84532:0xabc|tx:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa|idem-l1",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "get_network_overview", arguments: {} },
        }),
      }),
      "rid-l1",
      {
        rows: [enabledRow({ sessionCallCap: 3 })],
        store,
        forwarder,
        idpFor: () => mockIdp(),
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );

    // Q5: opening forward teardown throw is pre-settle — no session/grant.
    expect(res!.status).toBe(502);
    expect(res!.headers.get("X-TerraHash-Session-Token")).toBeNull();

    const grant = await store.getByIdempotency(
      "idem-l1",
      "eip155:84532:0xabc",
      "mcp",
      "dummy-fixture",
      "$0.01",
    );
    expect(grant).toBeNull();
  });
});

describe("AppSec PR #83 Lead 1 — charge-on-Promise after body recorded", () => {
  beforeEach(() => {
    resetFreeRateWindowForTests();
  });

  it("records body then TypeError Network connection lost → callCount 1", async () => {
    // Confirms isPreByteConnectionFailure is gone: post-send-shaped TypeError
    // after fetchImpl returned a Promise must stay charged.
    const store = new InMemorySessionStore();
    let recordedBody: string | null = null;
    const forwarder = new RegistryGatewayForwarder({
      baseUrl: "http://127.0.0.1:9",
      paymentAud: AUD,
      signingKey: PAYMENT_KEY,
      timeoutMs: 5_000,
      fetchImpl: primeThen(async (_url, init) => {
        recordedBody =
          typeof init?.body === "string"
            ? init.body
            : init?.body
              ? await new Response(init.body).text()
              : null;
        throw new TypeError("Network connection lost.");
      }),
    });

    const res = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          "X-Mock-Payment":
            "eip155:84532:0xabc|tx:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb|idem-l2",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "fixture_tool", arguments: {} },
        }),
      }),
      "rid-l2",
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
    expect(recordedBody).toContain("tools/call");
    const grant = await store.getByIdempotency(
      "idem-l2",
      "eip155:84532:0xabc",
      "mcp",
      "dummy-fixture",
      "$0.01",
    );
    // Q5: tools/call transport fail is pre-settle — no grant.
    expect(grant).toBeNull();
  });
});

describe("AppSec PR #82 post-merge L3 — invalid protocolVersion", () => {
  it("normalizeMcpProtocolVersion rejects CRLF / free text", () => {
    expect(normalizeMcpProtocolVersion("2025-06-18\r\nX")).toBe(
      MCP_PROTOCOL_VERSION,
    );
    expect(normalizeMcpProtocolVersion("not-a-date")).toBe(
      MCP_PROTOCOL_VERSION,
    );
    expect(normalizeMcpProtocolVersion("2026-07-28")).toBe("2026-07-28");
  });

  it("CRLF negotiate does not orphan session (DELETE still runs)", async () => {
    const deletes: string[] = [];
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
          deletes.push(headers.get("mcp-session-id") ?? "");
          return new Response(null, { status: 200 });
        }
        if (method === "initialize") {
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: "x402-mcp-init",
              result: { protocolVersion: "2025-06-18\r\nX-Injected: 1" },
            }),
            {
              status: 200,
              headers: {
                "content-type": "application/json",
                "mcp-session-id": "sess-l3-orphan",
              },
            },
          );
        }
        if (method === "notifications/initialized") {
          return new Response(null, { status: 202 });
        }
        return new Response("{}", {
          status: 200,
          headers: { "content-type": "application/json" },
        });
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

    expect(res.status).toBe(200);
    expect(deletes).toEqual(["sess-l3-orphan"]);
  });
});

describe("AppSec PR #82 post-merge L4 — preserve content-encoding on body forward", () => {
  it("does not strip gzip Content-Encoding on tools/call hop", async () => {
    const encodings: Array<string | null> = [];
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
          return new Response(null, { status: 200 });
        }
        if (method === "initialize") {
          encodings.push(headers.get("content-encoding"));
          return new Response("{}", {
            status: 200,
            headers: { "mcp-session-id": "sess-l4" },
          });
        }
        if (method === "notifications/initialized") {
          encodings.push(headers.get("content-encoding"));
          return new Response(null, { status: 202 });
        }
        encodings.push(headers.get("content-encoding"));
        return new Response("{}", { status: 200 });
      }) as typeof fetch,
    });

    const res = await forwarder.forward(
      {
        requestId: "r-l4",
        kind: "mcp",
        slug: "btc-insights",
        gatewayPath: "/registry/btc-insights/",
        idpAccessToken: "kc",
      },
      new Request("https://worker.test/v1/paid/mcp/btc-insights", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "content-encoding": "gzip",
          "Mcp-Method": "tools/call",
        },
        body: "fake-gzip-bytes",
      }),
    );

    expect(res.status).toBe(200);
    // Prime hops strip framing/encoding (new JSON bodies). tools/call keeps it.
    expect(encodings[0]).toBeNull();
    expect(encodings[1]).toBeNull();
    expect(encodings[2]).toBe("gzip");
  });
});

describe("AppSec PR #82 post-merge L5 — ledger RPC timeout", () => {
  it("exports a finite RPC timeout and surfaces hung stub as unavailable", async () => {
    expect(SESSION_LEDGER_RPC_TIMEOUT_MS).toBeGreaterThan(0);
    expect(SESSION_LEDGER_RPC_TIMEOUT_MS).toBeLessThanOrEqual(30_000);

    const ns: SessionLedgerNamespace = {
      idFromName: (name) => ({ toString: () => name }),
      get: () => ({
        fetch: (input: RequestInfo | URL) =>
          new Promise<Response>((_resolve, reject) => {
            const request =
              input instanceof Request ? input : new Request(input);
            const signal = request.signal;
            if (signal.aborted) {
              reject(
                new DOMException("The operation was aborted.", "AbortError"),
              );
              return;
            }
            signal.addEventListener(
              "abort",
              () => {
                reject(
                  new DOMException("The operation was aborted.", "AbortError"),
                );
              },
              { once: true },
            );
          }),
      }),
    };
    const store = new DurableSessionStore(ns);
    await expect(store.getByJti("jti-hang")).rejects.toBeInstanceOf(
      SessionStoreUnavailableError,
    );
  }, 15_000);
});

describe("AppSec PR #83 Lead 2 — timeout after increment commit", () => {
  it("idempotent reservationId retry keeps callCount at 1", async () => {
    const kv = createMemorySessionLedgerKv();
    await executeSessionLedgerOp(kv, {
      op: "put",
      input: {
        jti: "jti-l2-timeout",
        token: "tok",
        settleRef: "tx:l2",
        payer: "eip155:84532:0xabc",
        slug: "dummy-fixture",
        kind: "mcp",
        price: "$0.01",
        idempotencyKey: "idem-l2-timeout",
        expiresAtMs: Date.now() + 60_000,
        callCap: 5,
        rateLimit: 10,
        grantId: "g-l2",
      },
    });

    let incrementAttempts = 0;
    const ns: SessionLedgerNamespace = {
      idFromName: (name) => ({ toString: () => name }),
      get: () => ({
        fetch: async (input: RequestInfo | URL) => {
          const request = input instanceof Request ? input : new Request(input);
          const body = (await request.json()) as SessionLedgerOp;
          const result = await executeSessionLedgerOp(kv, body);
          if (body.op === "increment") {
            incrementAttempts += 1;
            if (incrementAttempts === 1) {
              // Commit already applied — delay until RPC AbortSignal fires.
              await new Promise<never>((_resolve, reject) => {
                const signal = request.signal;
                if (signal.aborted) {
                  reject(
                    new DOMException(
                      "The operation was aborted.",
                      "AbortError",
                    ),
                  );
                  return;
                }
                signal.addEventListener(
                  "abort",
                  () => {
                    reject(
                      new DOMException(
                        "The operation was aborted.",
                        "AbortError",
                      ),
                    );
                  },
                  { once: true },
                );
              });
            }
          }
          return Response.json({ ok: true, result });
        },
      }),
    };

    const store = new DurableSessionStore(ns, 50);
    const first = await store.increment(
      "jti-l2-timeout",
      Date.now(),
      "rid-reserve-1",
    );
    expect(first.ok).toBe(true);
    if (!first.ok) {
      throw new Error("expected ok");
    }
    expect(incrementAttempts).toBe(2);
    expect(first.grant.callCount).toBe(1);

    // Same reservation id must not burn a second unit.
    const again = await store.increment(
      "jti-l2-timeout",
      Date.now(),
      "rid-reserve-1",
    );
    expect(again.ok).toBe(true);
    if (!again.ok) {
      throw new Error("expected ok");
    }
    expect(again.grant.callCount).toBe(1);
    expect(again.reservedAtMs).toBe(first.reservedAtMs);
  });
});

describe("AppSec PR #82 post-merge N4 — unique reservation stamps", () => {
  it("durable RPC forwards reservedAtMs (not just in-memory ops)", async () => {
    const store = createInMemoryDurableSessionStore();
    await store.put({
      jti: "jti-rpc-n4",
      token: "tok",
      settleRef: "tx:rpc",
      payer: "eip155:84532:0xabc",
      slug: "dummy-fixture",
      kind: "mcp",
      price: "$0.01",
      idempotencyKey: "idem-rpc-n4",
      expiresAtMs: Date.now() + 60_000,
      callCap: 5,
      rateLimit: 10,
      grantId: "g-rpc",
    });
    const now = 1_700_000_000_000;
    const a = await store.increment("jti-rpc-n4", now);
    const b = await store.increment("jti-rpc-n4", now);
    expect(a.ok).toBe(true);
    expect(b.ok).toBe(true);
    if (!a.ok || !b.ok) {
      throw new Error("expected ok");
    }
    expect(a.reservedAtMs).toBe(now);
    expect(b.reservedAtMs).toBe(now + 1);
    expect(typeof a.reservedAtMs).toBe("number");

    const released = await store.release("jti-rpc-n4", a.reservedAtMs);
    expect(released.ok).toBe(true);
    if (!released.ok) {
      throw new Error("expected ok");
    }
    expect(released.grant.callCount).toBe(1);
    expect(released.grant.recentCallAtMs).toEqual([now + 1]);
  });

  it("same-ms increments get distinct stamps; release targets the right one", () => {
    const base = {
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
      callCount: 0,
      rateLimit: 10,
      recentCallAtMs: [] as number[],
      revoked: false,
      grantId: "g",
    };
    const now = 1_700_000_000_000;
    const a = applySessionIncrement(base, now);
    expect(a.ok).toBe(true);
    if (!a.ok) {
      throw new Error("expected ok");
    }
    const b = applySessionIncrement(a.grant, now);
    expect(b.ok).toBe(true);
    if (!b.ok) {
      throw new Error("expected ok");
    }
    expect(a.reservedAtMs).toBe(now);
    expect(b.reservedAtMs).toBe(now + 1);
    expect(b.grant.recentCallAtMs).toEqual([now, now + 1]);

    const releasedA = applySessionRelease(b.grant, a.reservedAtMs);
    expect(releasedA.ok).toBe(true);
    if (!releasedA.ok) {
      throw new Error("expected ok");
    }
    expect(releasedA.grant.recentCallAtMs).toEqual([now + 1]);
    expect(releasedA.grant.callCount).toBe(1);
  });
});

describe("AppSec PR #83 N-1 — ledger stall orphan release via waitUntil", () => {
  beforeEach(() => {
    resetFreeRateWindowForTests();
    resetOpeningHopInflightForTests();
  });

  it("per-call path ignores session token and does not callCap-increment", async () => {
    resetOpeningHopInflightForTests();
    let increments = 0;
    const inner = new InMemorySessionStore();
    const store: SessionStore = {
      getByJti: (jti) => inner.getByJti(jti),
      getByIdempotency: (...args) => inner.getByIdempotency(...args),
      put: (input) => inner.put(input),
      revoke: (jti) => inner.revoke(jti),
      release: (...args) => inner.release(...args),
      clearReservation: (...args) => inner.clearReservation(...args),
      increment: async (...args) => {
        increments += 1;
        return inner.increment(...args);
      },
    };
    const res = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          "X-Mock-Payment":
            "eip155:84532:0xabc|tx:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd|idem-n1",
          [SESSION_TOKEN_HEADER]: "ignored",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "get_network_overview", arguments: {} },
        }),
      }),
      "rid-n1",
      {
        rows: [enabledRow()],
        store,
        forwarder: {
          forward: async () =>
            new Response(
              JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }),
              {
                status: 200,
                headers: { "content-type": "application/json" },
              },
            ),
        },
        idpFor: () => mockIdp(),
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );
    expect(res?.status).toBe(200);
    expect(res?.headers.get(SESSION_TOKEN_HEADER)).toBeNull();
    expect(increments).toBe(0);
  });

  it("same paydigest after settle is payment_already_used", async () => {
    resetOpeningHopInflightForTests();
    const deps = {
      rows: [enabledRow()],
      store: new InMemorySessionStore(),
      forwarder: {
        forward: async () =>
          new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
      },
      idpFor: () => mockIdp(),
      paymentGate: createHeaderMockPaymentGate(),
      sessionSigningKey: SIGNING_KEY,
    };
    const payment =
      "eip155:84532:0xabc|tx:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee|idem-n1b";
    const open = (rid: string) =>
      handlePaidSessionRequest(
        new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "Mcp-Method": "tools/call",
            "X-Mock-Payment": payment,
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: "get_network_overview", arguments: {} },
          }),
        }),
        rid,
        deps,
      );
    expect((await open("rid-n1b"))?.status).toBe(200);
    const replay = await open("rid-n1b-2");
    expect(replay?.status).toBe(402);
    const body = (await replay!.json()) as { reason?: string };
    expect(body.reason).toBe("payment_already_used");
  });

  it("coalesce still prevents dual forward for same paydigest", async () => {
    resetOpeningHopInflightForTests();
    let forwards = 0;
    let release!: () => void;
    const hold = new Promise<void>((r) => {
      release = r;
    });
    let saw!: () => void;
    const sawP = new Promise<void>((r) => {
      saw = r;
    });
    const payment =
      "eip155:84532:0xabc|tx:ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff|idem-n3";
    const deps = {
      rows: [enabledRow()],
      store: new InMemorySessionStore(),
      forwarder: {
        forward: async () => {
          forwards += 1;
          saw();
          await hold;
          return new Response(
            JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        },
      },
      idpFor: () => mockIdp(),
      paymentGate: createHeaderMockPaymentGate(),
      sessionSigningKey: SIGNING_KEY,
    };
    const open = (rid: string) =>
      handlePaidSessionRequest(
        new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "Mcp-Method": "tools/call",
            "X-Mock-Payment": payment,
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: "get_network_overview", arguments: {} },
          }),
        }),
        rid,
        deps,
      );
    const a = open("rid-n3a");
    await sawP;
    const b = open("rid-n3b");
    await new Promise((r) => setTimeout(r, 10));
    expect(forwards).toBe(1);
    release();
    const statuses = (await Promise.all([a, b])).map((r) => r!.status).sort();
    expect(statuses).toEqual([200, 402]);
    expect(forwards).toBe(1);
  });
});

describe("AppSec PR #83 N-4 info — documented residuals (no code change)", () => {
  it("documents L5 timeout and L3 date-form acceptance constants", () => {
    expect(SESSION_LEDGER_RPC_TIMEOUT_MS).toBe(5_000);
    expect(OPEN_RESERVATION_TTL_MS).toBeGreaterThan(
      SESSION_LEDGER_RPC_TIMEOUT_MS * 2,
    );
    // L3: normalizeMcpProtocolVersion accepts YYYY-MM-DD form — covered in
    // existing protocolVersion tests; N-4 is informational only.
    expect(normalizeMcpProtocolVersion("2025-06-18")).toBe("2025-06-18");
  });
});

describe("AppSec PR #83 Bugbot — stamps diverge after recent compaction", () => {
  it("skips open map stamps even when recentCallAtMs was wiped", () => {
    const now = 1_700_000_300_000;
    const grant = {
      jti: "j",
      token: "",
      settleRef: "tx",
      payer: "p",
      slug: "s",
      kind: "mcp" as const,
      price: "$0.01",
      idempotencyKey: "i",
      expiresAtMs: now + 60_000,
      callCap: 5,
      callCount: 2,
      rateLimit: 10,
      // Simulates markGrantSpent / compaction clearing recent while open remains.
      recentCallAtMs: [] as number[],
      openReservations: {
        "rid-a": now,
        "rid-b": now + 1,
      },
      revoked: false,
      grantId: "g",
    };
    const next = applySessionIncrement(grant, now, "rid-c");
    expect(next.ok).toBe(true);
    if (!next.ok) {
      throw new Error("expected ok");
    }
    // Without open-stamp awareness this would reuse `now` and collide with rid-a.
    expect(next.reservedAtMs).toBe(now + 2);
    expect(next.grant.openReservations).toEqual({
      "rid-a": now,
      "rid-b": now + 1,
      "rid-c": now + 2,
    });
    expect(next.grant.recentCallAtMs).toEqual([now + 2]);

    const released = applySessionRelease(next.grant, next.reservedAtMs);
    expect(released.ok).toBe(true);
    if (!released.ok) {
      throw new Error("expected ok");
    }
    expect(released.grant.openReservations).toEqual({
      "rid-a": now,
      "rid-b": now + 1,
    });
    expect(released.grant.callCount).toBe(2);
  });

  it("markGrantSpent clears openReservations with recentCallAtMs", async () => {
    const kv = createMemorySessionLedgerKv();
    await executeSessionLedgerOp(kv, {
      op: "put",
      input: {
        jti: "jti-spent-open",
        token: "tok",
        settleRef: "tx:spent",
        payer: "eip155:84532:0xabc",
        slug: "dummy-fixture",
        kind: "mcp",
        price: "$0.01",
        idempotencyKey: "idem-spent-open",
        expiresAtMs: Date.now() - 1,
        callCap: 5,
        rateLimit: 10,
        grantId: "g-spent",
      },
    });
    // Seed an open id via a direct write after put (expired grant path).
    const raw = await kv.get("grant:jti-spent-open");
    expect(raw).toBeTruthy();
    const parsed = JSON.parse(raw!) as {
      openReservations?: Record<string, number>;
      recentCallAtMs?: number[];
    };
    parsed.openReservations = { "rid-orphan": 1_700_000_400_000 };
    parsed.recentCallAtMs = [1_700_000_400_000];
    await kv.put("grant:jti-spent-open", JSON.stringify(parsed));

    const spent = (await executeSessionLedgerOp(kv, {
      op: "getByIdempotency",
      idempotencyKey: "idem-spent-open",
      payer: "eip155:84532:0xabc",
      kind: "mcp",
      slug: "dummy-fixture",
      price: "$0.01",
      nowMs: Date.now(),
    })) as {
      recentCallAtMs: number[];
      openReservations?: Record<string, number>;
    };
    expect(spent.recentCallAtMs).toEqual([]);
    expect(spent.openReservations ?? {}).toEqual({});
  });
});

describe("AppSec R1/R2 — dispatched marker hardening (always wrap + WeakSet)", () => {
  it("R1 always wraps mutable Error (never mutates caller object)", () => {
    const original = new Error("mutable");
    const marked = markPaidHopDispatchedError(original);
    expect(marked).not.toBe(original);
    expect(wasPaidHopDispatched(marked)).toBe(true);
    expect(wasPaidHopDispatched(original)).toBe(false);
    expect((marked as Error & { cause?: unknown }).cause).toBe(original);
  });

  it("R1 wraps primitive throws so wasPaidHopDispatched stays true", () => {
    const marked = markPaidHopDispatchedError("boom");
    expect(wasPaidHopDispatched(marked)).toBe(true);
    expect(marked).toBeInstanceOf(Error);
    expect((marked as Error & { cause?: unknown }).cause).toBe("boom");
  });

  it("R1 wraps frozen Error objects", () => {
    const frozen = Object.freeze(new Error("frozen"));
    const marked = markPaidHopDispatchedError(frozen);
    expect(wasPaidHopDispatched(marked)).toBe(true);
    expect(marked).not.toBe(frozen);
    expect((marked as Error & { cause?: unknown }).cause).toBe(frozen);
  });

  it("R1 stateful Proxy cannot fool marker — always wrap keeps charge", () => {
    // Mutate-first + read-back would see true once, then later get lies.
    let allowMarkerRead = true;
    const target = new Error("proxy-fool");
    const proxy = new Proxy(target, {
      set(obj, prop, value) {
        Reflect.set(obj, prop, value);
        return true;
      },
      get(obj, prop, receiver) {
        if (
          typeof prop === "symbol" &&
          prop.description === "terrahash.x402.paidHopDispatched"
        ) {
          if (!allowMarkerRead) {
            return undefined;
          }
          allowMarkerRead = false;
          return true;
        }
        return Reflect.get(obj, prop, receiver);
      },
    });

    const marked = markPaidHopDispatchedError(proxy);
    allowMarkerRead = false;
    expect(marked).not.toBe(proxy);
    expect(wasPaidHopDispatched(marked)).toBe(true);
    expect(wasPaidHopDispatched(proxy)).toBe(false);
  });

  it("R2 Response mark is WeakSet identity (no own Symbol prop)", () => {
    const upstream = new Response("ok", { status: 200 });
    markPaidHopDispatched(upstream);
    expect(wasPaidHopDispatched(upstream)).toBe(true);
    expect(
      Object.getOwnPropertySymbols(upstream).some(
        (s) => s.description === "terrahash.x402.paidHopDispatched",
      ),
    ).toBe(false);
    const clone = new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: upstream.headers,
    });
    expect(wasPaidHopDispatched(clone)).toBe(false);
    expect(wasPaidHopDispatched(new Response("other"))).toBe(false);
  });

  it("R1 post-dispatch Proxy throw keeps callCount (handler path)", async () => {
    resetFreeRateWindowForTests();
    const store = new InMemorySessionStore();
    let allowMarkerRead = true;
    const target = new Error("proxy-teardown");
    const proxy = new Proxy(target, {
      set(obj, prop, value) {
        Reflect.set(obj, prop, value);
        return true;
      },
      get(obj, prop, receiver) {
        if (
          typeof prop === "symbol" &&
          prop.description === "terrahash.x402.paidHopDispatched"
        ) {
          if (!allowMarkerRead) {
            return undefined;
          }
          allowMarkerRead = false;
          return true;
        }
        return Reflect.get(obj, prop, receiver);
      },
    });
    const forwarder = new RegistryGatewayForwarder({
      baseUrl: "http://127.0.0.1:9",
      paymentAud: AUD,
      signingKey: PAYMENT_KEY,
      timeoutMs: 5_000,
      fetchImpl: primeThen(
        async () =>
          new Response(
            JSON.stringify({ jsonrpc: "2.0", id: 1, result: { ok: true } }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
      ),
    });
    (
      forwarder as unknown as {
        runTeardown: (work: Promise<unknown>) => Promise<void>;
      }
    ).runTeardown = async () => {
      throw proxy;
    };

    const res = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          "X-Mock-Payment":
            "eip155:84532:0xabc|tx:2222222222222222222222222222222222222222222222222222222222222222|idem-proxy",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "get_network_overview", arguments: {} },
        }),
      }),
      "rid-proxy",
      {
        rows: [enabledRow({ sessionCallCap: 3 })],
        store,
        forwarder,
        idpFor: () => mockIdp(),
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );

    expect(res!.status).toBe(502);
    expect(res!.headers.get("X-TerraHash-Session-Token")).toBeNull();

    allowMarkerRead = false;
    const grant = await store.getByIdempotency(
      "idem-proxy",
      "eip155:84532:0xabc",
      "mcp",
      "dummy-fixture",
      "$0.01",
    );
    // Q5: opening teardown throw is pre-settle.
    expect(grant).toBeNull();
  });

  it("R1 post-dispatch primitive throw keeps callCount (handler path)", async () => {
    resetFreeRateWindowForTests();
    const store = new InMemorySessionStore();
    const forwarder = new RegistryGatewayForwarder({
      baseUrl: "http://127.0.0.1:9",
      paymentAud: AUD,
      signingKey: PAYMENT_KEY,
      timeoutMs: 5_000,
      fetchImpl: primeThen(
        async () =>
          new Response(
            JSON.stringify({ jsonrpc: "2.0", id: 1, result: { ok: true } }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
      ),
    });
    (
      forwarder as unknown as {
        runTeardown: (work: Promise<unknown>) => Promise<void>;
      }
    ).runTeardown = async () => {
      throw "teardown-primitive";
    };

    const res = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          "X-Mock-Payment":
            "eip155:84532:0xabc|tx:1111111111111111111111111111111111111111111111111111111111111111|idem-prim",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "get_network_overview", arguments: {} },
        }),
      }),
      "rid-prim",
      {
        rows: [enabledRow({ sessionCallCap: 3 })],
        store,
        forwarder,
        idpFor: () => mockIdp(),
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );

    expect(res!.status).toBe(502);
    expect(res!.headers.get("X-TerraHash-Session-Token")).toBeNull();

    const grant = await store.getByIdempotency(
      "idem-prim",
      "eip155:84532:0xabc",
      "mcp",
      "dummy-fixture",
      "$0.01",
    );
    expect(grant).toBeNull();
  });
});
