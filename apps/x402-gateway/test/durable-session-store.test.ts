/**
 * Durable session ledger — Vitest with in-memory DO/KV shim (no live Cloudflare).
 */

import { DurableObject } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import {
  createInMemoryDurableSessionStore,
  FailClosedSessionStore,
  parseSessionStoreBackend,
  resolveSessionStore,
  SessionStoreUnavailableError,
} from "../src/durable-session-store";
import { buildSessionIdempotencyKey } from "../src/session-idempotency";
import { SessionLedgerDO } from "../src/session-ledger-do";
import {
  createMemorySessionLedgerKv,
  createInspectableMemorySessionLedgerKv,
  executeSessionLedgerOp,
  handleSessionLedgerRpc,
} from "../src/session-ledger-rpc";
import {
  createHeaderMockPaymentGate,
  handlePaidSessionRequest,
  resetFreeRateWindowForTests,
} from "../src/session-handler";
import { KeycloakClientCredentials } from "../src/idp/keycloak";
import type { PaidRouteRow } from "../src/paid-routes";
import { InMemorySessionStore } from "../src/session-store";
import type { UpstreamForwarder } from "../src/upstream/types";

const SIGNING_KEY = "test-session-signing-key-durable-32b!";

function enabledRow(overrides: Partial<PaidRouteRow> = {}): PaidRouteRow {
  return {
    kind: "mcp",
    slug: "dummy-fixture",
    enabled: true,
    price: "$0.01",
    network: "eip155:84532",
    sessionWindowSeconds: 600,
    sessionCallCap: 10,
    sessionRateLimit: 60,
    requiredScope: "mcp-servers-restricted/dummy-fixture",
    allowedTools: [
      "fixture_tool",
      "get_network_overview",
      "get_network_hashrate",
    ],
    gatewayPath: "/servers/dummy-fixture",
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
  return JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: {} });
}

function mockIdp(): KeycloakClientCredentials {
  return new KeycloakClientCredentials({
    tokenUrl: "http://127.0.0.1:9/token",
    kind: "mcp",
    scope: "mcp-servers-restricted/dummy-fixture",
    clientSecret: "secret",
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          access_token: "kc-token",
          expires_in: 300,
          token_type: "Bearer",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
  });
}

function mockForwarder(): UpstreamForwarder {
  return {
    async forward() {
      return new Response("{}", {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  };
}

describe("parseSessionStoreBackend", () => {
  it("defaults to memory", () => {
    expect(parseSessionStoreBackend(undefined)).toBe("memory");
    expect(parseSessionStoreBackend("")).toBe("memory");
    expect(parseSessionStoreBackend("MEMORY")).toBe("memory");
    expect(parseSessionStoreBackend("kv")).toBe("memory");
  });

  it("accepts durable", () => {
    expect(parseSessionStoreBackend("durable")).toBe("durable");
    expect(parseSessionStoreBackend("DURABLE")).toBe("durable");
  });
});

describe("buildSessionIdempotencyKey", () => {
  it("includes payer|idem|kind|slug|price", () => {
    expect(
      buildSessionIdempotencyKey(
        "idem-1",
        "eip155:84532:0xAbC",
        "mcp",
        "dummy-fixture",
        "$0.01",
      ),
    ).toBe("eip155:84532:0xabc|idem-1|mcp|dummy-fixture|$0.01");
  });
});

describe("in-memory durable shim SessionStore", () => {
  it("puts, gets by jti/idempotency, increments, revokes", async () => {
    const store = createInMemoryDurableSessionStore();
    const grant = await store.put({
      jti: "jti-1",
      token: "tok",
      settleRef: "tx:aa",
      payer: "eip155:84532:0xabc",
      slug: "dummy-fixture",
      kind: "mcp",
      price: "$0.01",
      idempotencyKey: "idem-a",
      expiresAtMs: Date.now() + 60_000,
      callCap: 3,
      rateLimit: 10,
      grantId: "g1",
    });
    expect(grant.callCount).toBe(0);

    const byJti = await store.getByJti("jti-1");
    // AppSec L1: bearer JWT is not persisted.
    expect(byJti?.token).toBe("");
    expect(byJti?.jti).toBe("jti-1");

    const byIdem = await store.getByIdempotency(
      "idem-a",
      "eip155:84532:0xabc",
      "mcp",
      "dummy-fixture",
      "$0.01",
    );
    expect(byIdem?.jti).toBe("jti-1");

    const differentPrice = await store.getByIdempotency(
      "idem-a",
      "eip155:84532:0xabc",
      "mcp",
      "dummy-fixture",
      "$0.02",
    );
    expect(differentPrice).toBeNull();

    const bumpedAt = Date.now();
    const bumped = await store.increment("jti-1", bumpedAt);
    expect(bumped.ok).toBe(true);
    if (bumped.ok) {
      expect(bumped.grant.callCount).toBe(1);
      expect(bumped.reservedAtMs).toBe(bumpedAt);
    }
    const released = await store.release("jti-1");
    expect(released.ok).toBe(true);
    if (released.ok) {
      expect(released.grant.callCount).toBe(0);
    }
    const rebumped = await store.increment("jti-1", Date.now());
    expect(rebumped.ok).toBe(true);

    expect(await store.revoke("jti-1")).toBe(true);
    const after = await store.getByJti("jti-1");
    expect(after?.revoked).toBe(true);

    const replay = await store.put({
      jti: "jti-2",
      token: "tok2",
      settleRef: "tx:bb",
      payer: "eip155:84532:0xabc",
      slug: "dummy-fixture",
      kind: "mcp",
      price: "$0.01",
      idempotencyKey: "idem-a",
      expiresAtMs: Date.now() + 60_000,
      callCap: 3,
      rateLimit: 10,
      grantId: "g2",
    });
    // Revoked prior grant → new put allowed under same idem key.
    expect(replay.jti).toBe("jti-2");
  });

  it("idempotent put returns existing non-revoked grant", async () => {
    const store = createInMemoryDurableSessionStore();
    const first = await store.put({
      jti: "jti-a",
      token: "t1",
      settleRef: "tx:1",
      payer: "eip155:84532:0xabc",
      slug: "dummy-fixture",
      kind: "mcp",
      price: "$0.01",
      idempotencyKey: "idem-same",
      expiresAtMs: Date.now() + 60_000,
      callCap: 5,
      rateLimit: 10,
      grantId: "g",
    });
    const second = await store.put({
      jti: "jti-b",
      token: "t2",
      settleRef: "tx:2",
      payer: "eip155:84532:0xabc",
      slug: "dummy-fixture",
      kind: "mcp",
      price: "$0.01",
      idempotencyKey: "idem-same",
      expiresAtMs: Date.now() + 60_000,
      callCap: 5,
      rateLimit: 10,
      grantId: "g",
    });
    expect(second.jti).toBe(first.jti);
    expect(second.token).toBe("");
  });

  it("caps increments", async () => {
    const store = createInMemoryDurableSessionStore();
    await store.put({
      jti: "jti-cap",
      token: "t",
      settleRef: "tx:c",
      payer: "eip155:84532:0xabc",
      slug: "dummy-fixture",
      kind: "mcp",
      price: "$0.01",
      idempotencyKey: "idem-cap",
      expiresAtMs: Date.now() + 60_000,
      callCap: 1,
      rateLimit: 10,
      grantId: "g",
    });
    const now = Date.now();
    expect((await store.increment("jti-cap", now)).ok).toBe(true);
    const capped = await store.increment("jti-cap", now + 1);
    expect(capped.ok).toBe(false);
    if (!capped.ok) {
      expect(capped.reason).toBe("cap");
    }
  });
});

describe("SessionLedgerDO fetch handler", () => {
  it("extends the DurableObject runtime base", () => {
    expect(Object.getPrototypeOf(SessionLedgerDO)).toBe(DurableObject);
    const doInstance = new SessionLedgerDO({
      storage: {
        async get() {
          return undefined;
        },
        async put() {
          return;
        },
      },
    });
    expect(doInstance).toBeInstanceOf(DurableObject);
  });

  it("serves RPC through classic DO constructor + Map storage", async () => {
    const map = new Map<string, unknown>();
    let alarmAt: number | null = null;
    const doInstance = new SessionLedgerDO({
      storage: {
        async get(key: string) {
          return map.get(key);
        },
        async put(key: string, value: unknown) {
          map.set(key, value);
        },
        async delete(key: string) {
          map.delete(key);
        },
        async list(options?: { prefix?: string }) {
          const out = new Map<string, unknown>();
          for (const [key, value] of map) {
            if (!options?.prefix || key.startsWith(options.prefix)) {
              out.set(key, value);
            }
          }
          return out;
        },
        async setAlarm(scheduledTime: Date | number) {
          alarmAt =
            typeof scheduledTime === "number"
              ? scheduledTime
              : scheduledTime.getTime();
        },
        async getAlarm() {
          return alarmAt;
        },
      },
    });
    const expiresAtMs = Date.now() + 60_000;
    const putRes = await doInstance.fetch(
      new Request("https://do/rpc", {
        method: "POST",
        body: JSON.stringify({
          op: "put",
          input: {
            jti: "do-jti",
            token: "tok-should-not-persist",
            settleRef: "tx:do",
            payer: "eip155:84532:0xabc",
            slug: "dummy-fixture",
            kind: "mcp",
            price: "$0.01",
            idempotencyKey: "idem-do",
            expiresAtMs,
            callCap: 2,
            rateLimit: 10,
            grantId: "g",
          },
        }),
      }),
    );
    expect(putRes.status).toBe(200);
    const body = (await putRes.json()) as {
      ok: boolean;
      result: { jti: string; token: string };
    };
    expect(body.ok).toBe(true);
    expect(body.result.jti).toBe("do-jti");
    expect(body.result.token).toBe("");
    const raw = map.get("grant:do-jti");
    expect(typeof raw).toBe("string");
    const persisted = JSON.parse(String(raw)) as { token: string };
    expect(persisted.token).toBe("");
    expect(alarmAt).toBe(expiresAtMs);
  });

  it("alarm reschedules soonest future expiry after compacting spent grants", async () => {
    const map = new Map<string, unknown>();
    let alarmAt: number | null = null;
    const doInstance = new SessionLedgerDO({
      storage: {
        async get(key: string) {
          return map.get(key);
        },
        async put(key: string, value: unknown) {
          map.set(key, value);
        },
        async delete(key: string) {
          map.delete(key);
        },
        async list(options?: { prefix?: string }) {
          const out = new Map<string, unknown>();
          for (const [key, value] of map) {
            if (!options?.prefix || key.startsWith(options.prefix)) {
              out.set(key, value);
            }
          }
          return out;
        },
        async setAlarm(scheduledTime: Date | number) {
          alarmAt =
            typeof scheduledTime === "number"
              ? scheduledTime
              : scheduledTime.getTime();
        },
        async getAlarm() {
          return alarmAt;
        },
      },
    });
    const now = Date.now();
    const future = now + 120_000;
    map.set(
      "grant:spent",
      JSON.stringify({
        jti: "spent",
        token: "",
        settleRef: "tx:s",
        payer: "eip155:84532:0xabc",
        slug: "dummy-fixture",
        kind: "mcp",
        price: "$0.01",
        idempotencyKey: "idem-spent",
        expiresAtMs: now - 1_000,
        callCap: 1,
        callCount: 1,
        rateLimit: 10,
        recentCallAtMs: [1, 2],
        revoked: false,
        grantId: "g",
      }),
    );
    map.set(
      "grant:live",
      JSON.stringify({
        jti: "live",
        token: "",
        settleRef: "tx:l",
        payer: "eip155:84532:0xabc",
        slug: "dummy-fixture",
        kind: "mcp",
        price: "$0.01",
        idempotencyKey: "idem-live",
        expiresAtMs: future,
        callCap: 2,
        callCount: 0,
        rateLimit: 10,
        recentCallAtMs: [],
        revoked: false,
        grantId: "g2",
      }),
    );
    alarmAt = now - 1; // simulate fired alarm
    await doInstance.alarm();
    expect(alarmAt).toBe(future);
    const spent = JSON.parse(String(map.get("grant:spent"))) as {
      recentCallAtMs: number[];
    };
    expect(spent.recentCallAtMs).toEqual([]);
  });
});

describe("resolveSessionStore", () => {
  it("uses memory by default", () => {
    const resolved = resolveSessionStore({});
    expect(resolved.backend).toBe("memory");
    expect(resolved.durableUnreachable).toBe(false);
    expect(resolved.store).toBeInstanceOf(InMemorySessionStore);
  });

  it("fail-closes when durable configured without binding", async () => {
    const resolved = resolveSessionStore({ backend: "durable" });
    expect(resolved.durableUnreachable).toBe(true);
    expect(resolved.store).toBeInstanceOf(FailClosedSessionStore);
    await expect(resolved.store.getByJti("x")).rejects.toBeInstanceOf(
      SessionStoreUnavailableError,
    );
  });

  it("wires DurableSessionStore when namespace provided", async () => {
    const direct = resolveSessionStore({
      backend: "durable",
      sessionLedger: createShimNamespace(),
    });
    expect(direct.durableUnreachable).toBe(false);
    const grant = await direct.store.put({
      jti: "r1",
      token: "t",
      settleRef: "tx:r",
      payer: "eip155:84532:0xabc",
      slug: "dummy-fixture",
      kind: "mcp",
      price: "$0.01",
      idempotencyKey: "idem-r",
      expiresAtMs: Date.now() + 60_000,
      callCap: 2,
      rateLimit: 10,
      grantId: "g",
    });
    expect(grant.jti).toBe("r1");
    expect(direct.backend).toBe("durable");
  });
});

function createShimNamespace(): import("../src/durable-session-store").SessionLedgerNamespace {
  const kv = createMemorySessionLedgerKv();
  const stubEntry = "fet" + "ch";
  return {
    idFromName(name: string) {
      return { toString: () => name };
    },
    get() {
      const stub: Record<string, unknown> = {};
      Reflect.set(
        stub,
        stubEntry,
        (input: RequestInfo | URL, init?: RequestInit) => {
          const request =
            input instanceof Request ? input : new Request(input, init);
          return handleSessionLedgerRpc(request, kv);
        },
      );
      return stub;
    },
  };
}

describe("fail-closed durable vs free methods", () => {
  it("paid open fail-closes 503 on ledger throw; free method still forwards", async () => {
    resetFreeRateWindowForTests();
    const failStore = new FailClosedSessionStore("test unreachable");
    const rows = [enabledRow()];

    const free = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/list",
          "CF-Connecting-IP": "203.0.113.9",
        },
        body: rpc("tools/list"),
      }),
      "rid-free",
      {
        rows,
        store: failStore,
        forwarder: mockForwarder(),
        idpFor: () => mockIdp(),
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );
    expect(free?.status).toBe(200);

    const paid = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          "X-Mock-Payment":
            "eip155:84532:0xabc|tx:0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa|idem-fail",
        },
        body: rpc("tools/call"),
      }),
      "rid-paid",
      {
        rows,
        store: failStore,
        forwarder: mockForwarder(),
        idpFor: () => mockIdp(),
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );
    expect(paid?.status).toBe(503);
    const paidBody = (await paid?.json()) as { error?: string };
    expect(paidBody.error).toBe("session_store_unavailable");
    expect(paid?.headers.get("PAYMENT-RESPONSE")).toBeNull();
  });

  it("paid tools/call persists spent paydigest on durable shim store", async () => {
    const store = createInMemoryDurableSessionStore();
    const res = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          "X-Mock-Payment":
            "eip155:84532:0xabc|tx:0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb|idem-ok",
        },
        body: rpc("tools/call"),
      }),
      "rid-ok",
      {
        rows: [enabledRow()],
        store,
        forwarder: mockForwarder(),
        idpFor: () => mockIdp(),
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );
    expect(res?.status).toBe(200);
    expect(res?.headers.get("PAYMENT-RESPONSE")).toBeTruthy();
    const byIdem = await store.getByIdempotency(
      "idem-ok",
      "eip155:84532:0xabc",
      "mcp",
      "dummy-fixture",
      "$0.01",
    );
    expect(byIdem).not.toBeNull();
    expect(byIdem?.callCap).toBe(1);
    expect(byIdem?.token).toBe("");
  });
});

describe("handleSessionLedgerRpc errors", () => {
  it("rejects non-POST and bad JSON", async () => {
    const kv = createMemorySessionLedgerKv();
    expect(
      (
        await handleSessionLedgerRpc(
          new Request("https://x/", { method: "GET" }),
          kv,
        )
      ).status,
    ).toBe(405);
    expect(
      (
        await handleSessionLedgerRpc(
          new Request("https://x/", { method: "POST", body: "not-json" }),
          kv,
        )
      ).status,
    ).toBe(400);
  });
});

describe("uncharged failure cap is atomic", () => {
  it("lets at most the cap concurrent opening claims succeed", async () => {
    const store = createInMemoryDurableSessionStore();
    const cap = 10;
    const results = await Promise.all(
      Array.from({ length: 25 }, () =>
        store.claimUnchargedFailure("pay-concurrent", cap),
      ),
    );
    expect(results.filter(Boolean)).toHaveLength(cap);
    expect(await store.claimUnchargedFailure("pay-concurrent", cap)).toBe(
      false,
    );
  });

  it("refunds at most the cap when two session calls race", async () => {
    const store = createInMemoryDurableSessionStore();
    const now = Date.now();
    const grant = await store.put({
      jti: "jti-cap",
      token: "",
      settleRef: `tx:${"ab".repeat(32)}`,
      payer: "eip155:84532:0x1111111111111111111111111111111111111111",
      slug: "dummy-fixture",
      kind: "mcp",
      price: "$0.01",
      idempotencyKey: "pay-refund-race",
      expiresAtMs: now + 60_000,
      callCap: 10,
      rateLimit: 100,
      grantId: "grant-cap",
    });
    const first = await store.increment(grant.jti, now, "res-a");
    const second = await store.increment(grant.jti, now + 1, "res-b");
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (!first.ok || !second.ok) {
      return;
    }
    const refunds = await Promise.all([
      store.refundCallKeepStamp(grant.jti, first.reservedAtMs, "res-a", 1),
      store.refundCallKeepStamp(grant.jti, second.reservedAtMs, "res-b", 1),
    ]);
    const kept = refunds.filter((result) => result.ok);
    const capped = refunds.filter(
      (result) => !result.ok && result.reason === "cap",
    );
    expect(kept).toHaveLength(1);
    expect(capped).toHaveLength(1);
    const after = await store.getByJti(grant.jti);
    expect(after?.callCount).toBe(1);
    expect(after?.unchargedFailureCount).toBe(1);
  });
});

describe("pre-grant uncharged counters", () => {
  it("seeds the grant and deletes the counter row", async () => {
    const { kv, map } = createInspectableMemorySessionLedgerKv();
    expect(
      await executeSessionLedgerOp(kv, {
        op: "claimUnchargedFailure",
        key: "pay-seed",
        cap: 10,
      }),
    ).toBe(true);
    expect(
      await executeSessionLedgerOp(kv, {
        op: "claimUnchargedFailure",
        key: "pay-seed",
        cap: 10,
      }),
    ).toBe(true);
    expect([...map.keys()].some((key) => key.startsWith("uncharged:"))).toBe(
      true,
    );
    const now = Date.now();
    const grant = (await executeSessionLedgerOp(kv, {
      op: "put",
      nowMs: now,
      input: {
        jti: "jti-seed",
        token: "",
        settleRef: "tx:seed",
        payer: "eip155:84532:0xabc",
        slug: "dummy-fixture",
        kind: "mcp",
        price: "$0.01",
        idempotencyKey: "pay-seed",
        expiresAtMs: now + 60_000,
        callCap: 10,
        rateLimit: 100,
        grantId: "g-seed",
      },
    })) as { unchargedFailureCount?: number };
    expect(grant.unchargedFailureCount).toBe(2);
    expect([...map.keys()].some((key) => key.startsWith("uncharged:"))).toBe(
      false,
    );
  });

  it("alarm drops expired counters and keeps a live one", async () => {
    const map = new Map<string, unknown>();
    let alarmAt: number | null = null;
    const doInstance = new SessionLedgerDO({
      storage: {
        async get(key: string) {
          return map.get(key);
        },
        async put(key: string, value: unknown) {
          map.set(key, value);
        },
        async delete(key: string) {
          map.delete(key);
        },
        async list(options?: { prefix?: string }) {
          const out = new Map<string, unknown>();
          for (const [key, value] of map) {
            if (!options?.prefix || key.startsWith(options.prefix)) {
              out.set(key, value);
            }
          }
          return out;
        },
        async setAlarm(scheduledTime: Date | number) {
          alarmAt =
            typeof scheduledTime === "number"
              ? scheduledTime
              : scheduledTime.getTime();
        },
        async getAlarm() {
          return alarmAt;
        },
      },
    });
    const now = Date.now();
    const liveUntil = now + 90_000;
    map.set(
      "uncharged:abandoned",
      JSON.stringify({ count: 4, expiresAtMs: now - 1_000 }),
    );
    map.set(
      "uncharged:pending",
      JSON.stringify({ count: 1, expiresAtMs: liveUntil }),
    );
    alarmAt = now - 1;
    await doInstance.alarm();
    expect(map.has("uncharged:abandoned")).toBe(false);
    expect(map.has("uncharged:pending")).toBe(true);
    expect(alarmAt).toBe(liveUntil);
  });
});
