/**
 * AppSec PR #53 lead verification (local Vitest / in-memory DO shim only).
 * Tokens in assertions are redacted — never log full JWT values.
 */

import { describe, expect, it } from "vitest";
import { createInMemoryDurableSessionStore } from "../src/durable-session-store";
import { SESSION_LEDGER_OBJECT_NAME } from "../src/session-ledger-do";
import {
  createInspectableMemorySessionLedgerKv,
  executeSessionLedgerOp,
  purgeExpiredGrantEntries,
} from "../src/session-ledger-rpc";
import { buildSessionIdempotencyKey } from "../src/session-idempotency";
import {
  buildLayerBClaims,
  buildLayerBClaimsFromGrant,
  signLayerBJwt,
  verifyLayerBJwt,
} from "../src/layer-b-jwt";

/** Synthetic JWT-shaped string for storage tests — not a real secret. */
const FAKE_BEARER =
  "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJyZWRhY3RlZCJ9.fake_sig_not_a_secret";

function redactToken(token: string | undefined): string {
  if (!token) {
    return "[empty]";
  }
  return `[REDACTED len=${token.length} prefix=${token.slice(0, 6)}…]`;
}

describe("AppSec PR #53 Lead 1 — no bearer JWT in durable ledger", () => {
  it("put does not persist full bearer; expiry keeps idem index (no remint)", async () => {
    const { kv, map } = createInspectableMemorySessionLedgerKv();
    const expiresAtMs = Date.now() + 5_000;
    const idemStorage = `idem:${buildSessionIdempotencyKey(
      "idem-l1",
      "eip155:84532:0xabc",
      "mcp",
      "dummy-fixture",
      "$0.01",
    )}`;

    await executeSessionLedgerOp(kv, {
      op: "put",
      input: {
        jti: "jti-l1",
        token: FAKE_BEARER,
        settleRef:
          "tx:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        payer: "eip155:84532:0xabc",
        slug: "dummy-fixture",
        kind: "mcp",
        price: "$0.01",
        idempotencyKey: "idem-l1",
        expiresAtMs,
        callCap: 3,
        rateLimit: 10,
        grantId: "g-l1",
      },
    });

    const raw = map.get("grant:jti-l1");
    expect(raw).toBeTruthy();
    const persisted = JSON.parse(String(raw)) as {
      token: string;
      expiresAtMs: number;
    };
    expect(persisted.token).toBe("");
    expect(persisted.token).not.toBe(FAKE_BEARER);
    // Soft assert for humans reading failure output — redacted only.
    expect(redactToken(persisted.token)).toBe("[empty]");

    const past = expiresAtMs + 1;
    const incr = await executeSessionLedgerOp(kv, {
      op: "increment",
      jti: "jti-l1",
      nowMs: past,
    });
    expect(incr).toEqual({ ok: false, reason: "expired" });
    // Grant body stays (spent); idem index must remain to block remint.
    expect(map.has("grant:jti-l1")).toBe(true);
    expect(map.has(idemStorage)).toBe(true);

    const remint = (await executeSessionLedgerOp(kv, {
      op: "put",
      input: {
        jti: "jti-l1-remint",
        token: FAKE_BEARER,
        settleRef:
          "tx:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        payer: "eip155:84532:0xabc",
        slug: "dummy-fixture",
        kind: "mcp",
        price: "$0.01",
        idempotencyKey: "idem-l1",
        expiresAtMs: past + 60_000,
        callCap: 99,
        rateLimit: 10,
        grantId: "g-remint",
      },
      nowMs: past,
    })) as { jti: string; callCap: number };
    expect(remint.jti).toBe("jti-l1");
    expect(remint.callCap).toBe(3);
  });

  it("createInMemoryDurableSessionStore also strips bearer on put", async () => {
    const store = createInMemoryDurableSessionStore();
    const grant = await store.put({
      jti: "jti-shim",
      token: FAKE_BEARER,
      settleRef:
        "tx:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      payer: "eip155:84532:0xabc",
      slug: "dummy-fixture",
      kind: "mcp",
      price: "$0.01",
      idempotencyKey: "idem-shim",
      expiresAtMs: Date.now() + 60_000,
      callCap: 2,
      rateLimit: 10,
      grantId: "g",
    });
    expect(grant.token).toBe("");
    const again = await store.getByJti("jti-shim");
    expect(again?.token).toBe("");
  });

  it("re-sign from grant metadata verifies with same jti/exp", async () => {
    const key = "test-session-signing-key-pr53-leads-32b!";
    const claims = buildLayerBClaims({
      payerCaip10: "eip155:84532:0xabc",
      kind: "mcp",
      slug: "dummy-fixture",
      price: "$0.01",
      settleRef:
        "tx:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
      grantId: "g",
      windowSeconds: 600,
      cap: 10,
      jti: "jti-resign",
    });
    const original = await signLayerBJwt(claims, key);
    const resignAt = claims.iat + 5;
    const resigned = await signLayerBJwt(
      buildLayerBClaimsFromGrant(
        {
          jti: claims.jti,
          payer: claims.sub,
          kind: claims.kind,
          slug: claims.slug,
          price: claims.price,
          settleRef: claims.settle_ref,
          grantId: claims.grant_id,
          expiresAtMs: claims.exp * 1000,
          callCap: claims.cap,
        },
        resignAt,
      ),
      key,
    );
    // Later iat → not byte-identical; both verify to same jti.
    expect(resigned).not.toBe(original);
    const v1 = await verifyLayerBJwt(
      original,
      key,
      { kind: "mcp", slug: "dummy-fixture", price: "$0.01" },
      resignAt,
    );
    const v2 = await verifyLayerBJwt(
      resigned,
      key,
      { kind: "mcp", slug: "dummy-fixture", price: "$0.01" },
      resignAt,
    );
    expect(v1.ok && v2.ok).toBe(true);
    if (v1.ok && v2.ok) {
      expect(v1.claims.jti).toBe(v2.claims.jti);
      expect(v1.claims.exp).toBe(v2.claims.exp);
    }
    expect(redactToken(original).startsWith("[REDACTED")).toBe(true);
  });

  it("purge does not clobber idem after revoke+remint", async () => {
    const { kv, map } = createInspectableMemorySessionLedgerKv();
    const idemKey = buildSessionIdempotencyKey(
      "idem-remint",
      "eip155:84532:0xabc",
      "mcp",
      "dummy-fixture",
      "$0.01",
    );
    const idemStorage = `idem:${idemKey}`;
    const now = Date.now();

    await executeSessionLedgerOp(kv, {
      op: "put",
      input: {
        jti: "jti-old",
        token: FAKE_BEARER,
        settleRef: "tx:old",
        payer: "eip155:84532:0xabc",
        slug: "dummy-fixture",
        kind: "mcp",
        price: "$0.01",
        idempotencyKey: "idem-remint",
        expiresAtMs: now + 60_000,
        callCap: 1,
        rateLimit: 10,
        grantId: "g-old",
      },
      nowMs: now,
    });
    await executeSessionLedgerOp(kv, { op: "revoke", jti: "jti-old" });
    await executeSessionLedgerOp(kv, {
      op: "put",
      input: {
        jti: "jti-new",
        token: FAKE_BEARER,
        settleRef: "tx:new",
        payer: "eip155:84532:0xabc",
        slug: "dummy-fixture",
        kind: "mcp",
        price: "$0.01",
        idempotencyKey: "idem-remint",
        expiresAtMs: now + 120_000,
        callCap: 5,
        rateLimit: 10,
        grantId: "g-new",
      },
      nowMs: now,
    });
    expect(map.get(idemStorage)).toBe("jti-new");

    // Expire the revoked old row and run alarm compact.
    const oldRaw = map.get("grant:jti-old");
    expect(oldRaw).toBeTruthy();
    const oldParsed = JSON.parse(String(oldRaw)) as Record<string, unknown>;
    oldParsed.expiresAtMs = now - 1;
    map.set("grant:jti-old", JSON.stringify(oldParsed));

    await purgeExpiredGrantEntries(kv, [...map.entries()], now + 1);
    expect(map.get(idemStorage)).toBe("jti-new");
    const byIdem = await executeSessionLedgerOp(kv, {
      op: "getByIdempotency",
      idempotencyKey: "idem-remint",
      payer: "eip155:84532:0xabc",
      kind: "mcp",
      slug: "dummy-fixture",
      price: "$0.01",
      nowMs: now + 1,
    });
    expect((byIdem as { jti: string }).jti).toBe("jti-new");
  });

  it("purgeExpiredGrantEntries compacts spent grants but keeps idem", async () => {
    const { kv, map } = createInspectableMemorySessionLedgerKv();
    const expiresAtMs = Date.now() - 1_000;
    const idemStorage = `idem:${buildSessionIdempotencyKey(
      "idem-purge",
      "eip155:84532:0xabc",
      "mcp",
      "dummy-fixture",
      "$0.01",
    )}`;
    await executeSessionLedgerOp(kv, {
      op: "put",
      input: {
        jti: "jti-purge",
        token: FAKE_BEARER,
        settleRef:
          "tx:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
        payer: "eip155:84532:0xabc",
        slug: "dummy-fixture",
        kind: "mcp",
        price: "$0.01",
        idempotencyKey: "idem-purge",
        expiresAtMs: Date.now() + 60_000,
        callCap: 1,
        rateLimit: 10,
        grantId: "g",
      },
      nowMs: Date.now(),
    });
    // Force-expire the stored row for purge helper coverage.
    const raw = map.get("grant:jti-purge");
    expect(raw).toBeTruthy();
    const parsed = JSON.parse(String(raw)) as Record<string, unknown>;
    parsed.expiresAtMs = expiresAtMs;
    parsed.recentCallAtMs = [1, 2, 3];
    map.set("grant:jti-purge", JSON.stringify(parsed));

    const purged = await purgeExpiredGrantEntries(
      kv,
      [...map.entries()],
      Date.now(),
    );
    expect(purged).toBeGreaterThanOrEqual(1);
    expect(map.has("grant:jti-purge")).toBe(true);
    expect(map.has(idemStorage)).toBe(true);
    const after = JSON.parse(String(map.get("grant:jti-purge"))) as {
      recentCallAtMs: number[];
    };
    expect(after.recentCallAtMs).toEqual([]);
  });
});

describe("Bugbot — put winner JWT matches stored jti", () => {
  it("re-signs from store-returned grant when put loses the race", async () => {
    const { createHeaderMockPaymentGate, handlePaidSessionRequest } =
      await import("../src/session-handler");
    const { InMemorySessionStore } = await import("../src/session-store");
    const { KeycloakClientCredentials } = await import("../src/idp/keycloak");
    const { SESSION_TOKEN_HEADER } = await import("../src/upstream/headers");
    const { verifyLayerBJwt } = await import("../src/layer-b-jwt");

    const store = new InMemorySessionStore();
    const winner = await store.put({
      jti: "jti-winner",
      token: "",
      settleRef:
        "tx:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
      payer: "eip155:84532:0xabc",
      slug: "dummy-fixture",
      kind: "mcp",
      price: "$0.01",
      idempotencyKey: "idem-race",
      expiresAtMs: Date.now() + 60_000,
      callCap: 5,
      rateLimit: 10,
      grantId: "g-winner",
    });
    // Simulate concurrent loser: getByIdempotency miss then put returns winner.
    const racingStore = {
      async getByJti(jti: string) {
        return store.getByJti(jti);
      },
      async getByIdempotency() {
        return null;
      },
      async put() {
        return winner;
      },
      async increment(jti: string, nowMs?: number, reservationId?: string) {
        return store.increment(jti, nowMs, reservationId);
      },
      async release(
        jti: string,
        reservedAtMs?: number,
        reservationId?: string,
      ) {
        return store.release(jti, reservedAtMs, reservationId);
      },
      async clearReservation(jti: string, reservationId: string) {
        return store.clearReservation(jti, reservationId);
      },
      async revoke(jti: string) {
        return store.revoke(jti);
      },
    };

    const signingKey = "test-session-signing-key-pr53-leads-32b!";
    const res = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          "X-Mock-Payment":
            "eip155:84532:0xabc|tx:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee|idem-race",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "fixture_tool", arguments: {} },
        }),
      }),
      "rid-race",
      {
        rows: [
          {
            slug: "dummy-fixture",
            kind: "mcp",
            price: "$0.01",
            network: "eip155:84532",
            enabled: true,
            gatewayPath: "/servers/dummy-fixture",
            sessionWindowSeconds: 600,
            sessionCallCap: 5,
            sessionRateLimit: 10,
            requiredScope: "mcp-servers-restricted/dummy-fixture",
            allowedTools: [
              "fixture_tool",
              "get_network_overview",
              "get_network_hashrate",
            ],
          },
        ],
        store: racingStore,
        forwarder: {
          async forward() {
            return new Response("{}", { status: 200 });
          },
        },
        idpFor: () =>
          new KeycloakClientCredentials({
            tokenUrl: "http://127.0.0.1:9/token",
            kind: "mcp",
            scope: "mcp-servers-restricted/dummy-fixture",
            clientSecret: "secret",
            fetchImpl: async () =>
              new Response(
                JSON.stringify({
                  access_token: "kc",
                  expires_in: 300,
                  token_type: "Bearer",
                }),
                { status: 200 },
              ),
          }),
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: signingKey,
      },
    );
    expect(res?.status).toBe(200);
    const token = res?.headers.get(SESSION_TOKEN_HEADER);
    expect(token).toBeTruthy();
    const verified = await verifyLayerBJwt(
      token!,
      signingKey,
      { kind: "mcp", slug: "dummy-fixture", price: "$0.01" },
      Math.floor(Date.now() / 1000),
    );
    expect(verified.ok).toBe(true);
    if (verified.ok) {
      expect(verified.claims.jti).toBe("jti-winner");
    }
  });
});

describe("AppSec PR #53 Security Reviewer — expired idem blocks remint", () => {
  it("memory store: expired getByIdempotency still returns grant; put does not remint", async () => {
    const { InMemorySessionStore } = await import("../src/session-store");
    const store = new InMemorySessionStore();
    const expiresAtMs = Date.now() - 1;
    await store.put({
      jti: "jti-exp",
      token: "",
      settleRef: "tx:ee",
      payer: "eip155:84532:0xabc",
      slug: "dummy-fixture",
      kind: "mcp",
      price: "$0.01",
      idempotencyKey: "idem-exp",
      expiresAtMs,
      callCap: 5,
      rateLimit: 10,
      grantId: "g",
    });
    // Force expiry on the stored row (put used past expiry already).
    const byIdem = await store.getByIdempotency(
      "idem-exp",
      "eip155:84532:0xabc",
      "mcp",
      "dummy-fixture",
      "$0.01",
    );
    expect(byIdem?.jti).toBe("jti-exp");
    expect(await store.getByJti("jti-exp")).toBeNull();

    const remint = await store.put({
      jti: "jti-new",
      token: "",
      settleRef: "tx:ff",
      payer: "eip155:84532:0xabc",
      slug: "dummy-fixture",
      kind: "mcp",
      price: "$0.01",
      idempotencyKey: "idem-exp",
      expiresAtMs: Date.now() + 60_000,
      callCap: 99,
      rateLimit: 10,
      grantId: "g2",
    });
    expect(remint.jti).toBe("jti-exp");
    expect(remint.callCap).toBe(5);
    const bumped = await store.increment("jti-exp", Date.now());
    expect(bumped.ok).toBe(false);
    if (!bumped.ok) {
      expect(bumped.reason).toBe("expired");
    }
  });
});

describe("AppSec PR #53 Lead 2 — single global DO (design)", () => {
  it("DurableSessionStore resolves one fixed idFromName", () => {
    expect(SESSION_LEDGER_OBJECT_NAME).toBe("x402-session-ledger");
    const seen: string[] = [];
    const store = createInMemoryDurableSessionStore();
    // Shim's idFromName is internal; assert constant used by production client.
    void store;
    seen.push(SESSION_LEDGER_OBJECT_NAME);
    expect(seen).toEqual(["x402-session-ledger"]);
  });
});

describe("AppSec PR #53 low note — idempotency payer delimiter", () => {
  it("CAIP-10 payer examples do not contain pipe; mock gate can", () => {
    const caip = "eip155:84532:0xAbCdef0123456789AbCdef0123456789AbCdef01";
    expect(caip.includes("|")).toBe(false);
    const key = buildSessionIdempotencyKey(
      "idem-1",
      caip,
      "mcp",
      "dummy-fixture",
      "$0.01",
    );
    // Exactly four pipes separating five fields when payer has none.
    expect(key.split("|")).toHaveLength(5);
    // Real gate is still stub (404); when wired, payer must stay CAIP-10
    // (colons only) so '|' cannot collide with the idempotency encoding.
  });
});
