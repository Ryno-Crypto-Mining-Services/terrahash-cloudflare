/**
 * MCP streamable-HTTP Accept negotiation, local unpaid handshake, session
 * call cap of 10, and production durable session ledger config.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it } from "vitest";
import paidRoutesJson from "../config/paid-routes.json";
import wranglerJson from "../wrangler.json";
import { PAID_MCP_BTC_INSIGHTS_DESCRIPTION } from "../src/discovery";
import {
  BTC_INSIGHTS_TOOL_SNAPSHOT,
  filterToolsSnapshot,
  isFreeMcpMethod,
  localFreeMcpResponse,
} from "../src/mcp-free-responses";
import { acceptIncludesEventStream, acceptsJson } from "../src/mcp-method";
import { validatePaidRoutes } from "../src/paid-routes";
import type { PaidRouteRow } from "../src/paid-routes";
import { KeycloakClientCredentials } from "../src/idp/keycloak";
import { buildLayerBClaims, signLayerBJwt } from "../src/layer-b-jwt";
import {
  createChallengeOnlyPaymentGate,
  createHeaderMockPaymentGate,
  handlePaidSessionRequest,
  resetFreeRateWindowForTests,
} from "../src/session-handler";
import { InMemorySessionStore } from "../src/session-store";
import type { SessionStore } from "../src/session-store";
import {
  createInMemoryDurableSessionStore,
  SessionStoreUnavailableError,
} from "../src/durable-session-store";
import {
  SESSION_CALLS_REMAINING_HEADER,
  SESSION_EXPIRES_AT_HEADER,
  SESSION_TOKEN_HEADER,
} from "../src/upstream/headers";
import type { UpstreamForwarder } from "../src/upstream/types";
import { MCP_PROTOCOL_VERSION } from "../src/upstream/mcp-session";

const SIGNING_KEY = "test-session-signing-key-not-a-secret-for-ci";
const COMBINED_ACCEPT = "application/json, text/event-stream";

const here = dirname(fileURLToPath(import.meta.url));

function btcRow(overrides: Partial<PaidRouteRow> = {}): PaidRouteRow {
  const table = validatePaidRoutes(paidRoutesJson);
  if (!table.ok) {
    throw new Error(table.errors.join("; "));
  }
  const row = table.rows.find(
    (candidate) =>
      candidate.kind === "mcp" && candidate.slug === "btc-insights",
  );
  if (!row) {
    throw new Error("btc-insights row missing");
  }
  return { ...row, enabled: true, ...overrides };
}

function rpc(method: string, extra: Record<string, unknown> = {}): string {
  const body: Record<string, unknown> = {
    jsonrpc: "2.0",
    id: 1,
    method,
    ...extra,
  };
  if (method === "tools/call" && body.params === undefined) {
    body.params = {
      name: "get_pool_hashrate",
      arguments: { currency_type: "BTC" },
    };
  }
  if (method === "initialize" && body.params === undefined) {
    body.params = {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "test-client", version: "1" },
    };
  }
  return JSON.stringify(body);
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

function mockForwarder(onCall?: () => void): UpstreamForwarder {
  return {
    forward: async () => {
      onCall?.();
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      );
    },
  };
}

describe("acceptsJson", () => {
  it("allows absent, JSON, wildcards, and the combined streamable-HTTP header", () => {
    expect(acceptsJson(null)).toBe(true);
    expect(acceptsJson("")).toBe(true);
    expect(acceptsJson("   ")).toBe(true);
    expect(acceptsJson("application/json")).toBe(true);
    expect(acceptsJson("APPLICATION/JSON")).toBe(true);
    expect(acceptsJson("application/json; charset=utf-8")).toBe(true);
    expect(acceptsJson("application/*")).toBe(true);
    expect(acceptsJson("*/*")).toBe(true);
    expect(acceptsJson(COMBINED_ACCEPT)).toBe(true);
    expect(acceptsJson("text/event-stream, application/json")).toBe(true);
    expect(
      acceptsJson("application/json, text/event-stream; charset=utf-8"),
    ).toBe(true);
  });

  it("rejects Accept lists that offer no JSON-compatible type", () => {
    expect(acceptsJson("text/event-stream")).toBe(false);
    expect(acceptsJson("text/event-stream; charset=utf-8")).toBe(false);
    expect(acceptsJson("application/x-ndjson")).toBe(false);
    expect(acceptsJson("text/html")).toBe(false);
    expect(acceptsJson("text/event-stream, application/xml")).toBe(false);
  });

  it("ignores JSON-compatible types offered at q=0", () => {
    expect(acceptsJson("application/json;q=0")).toBe(false);
    expect(acceptsJson("application/json;q=0, text/event-stream")).toBe(false);
    expect(acceptsJson("text/event-stream, application/json; q=0")).toBe(false);
    expect(acceptsJson("*/*;q=0")).toBe(false);
    expect(acceptsJson("application/*;q=0.0")).toBe(false);
    expect(acceptsJson("application/json;q=0.1, text/event-stream")).toBe(true);
    expect(acceptsJson("application/json;charset=utf-8;q=0")).toBe(false);
  });
});

describe("acceptIncludesEventStream", () => {
  it("matches text/event-stream at q > 0, including the stock combined header", () => {
    expect(acceptIncludesEventStream(null)).toBe(false);
    expect(acceptIncludesEventStream("")).toBe(false);
    expect(acceptIncludesEventStream("   ")).toBe(false);
    expect(acceptIncludesEventStream("application/json")).toBe(false);
    expect(acceptIncludesEventStream("*/*")).toBe(false);
    expect(acceptIncludesEventStream(COMBINED_ACCEPT)).toBe(true);
    expect(acceptIncludesEventStream("TEXT/EVENT-STREAM")).toBe(true);
    expect(acceptIncludesEventStream("text/event-stream; charset=utf-8")).toBe(
      true,
    );
    expect(acceptIncludesEventStream("text/event-stream;q=0")).toBe(false);
    expect(
      acceptIncludesEventStream("application/json, text/event-stream;q=0"),
    ).toBe(false);
    expect(
      acceptIncludesEventStream("text/event-stream;q=0.1, application/json"),
    ).toBe(true);
  });
});

describe("btc-insights tools snapshot drift", () => {
  it("matches paid-routes.json allowedTools exactly", () => {
    const row = btcRow();
    const snapshotNames = BTC_INSIGHTS_TOOL_SNAPSHOT.map((tool) => tool.name);
    expect(snapshotNames).toEqual([...(row.allowedTools ?? [])]);
    expect(
      filterToolsSnapshot(row.allowedTools).map((tool) => tool.name),
    ).toEqual([...(row.allowedTools ?? [])]);
  });
});

describe("local free MCP handshake", () => {
  it("initialize returns negotiated protocolVersion, tools capabilities, serverInfo", () => {
    const body = JSON.parse(
      rpc("initialize", {
        params: {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: "c", version: "1" },
        },
      }),
    ) as Record<string, unknown>;
    const res = localFreeMcpResponse({
      method: "initialize",
      body,
      allowedTools: btcRow().allowedTools,
      requestId: "rid-init",
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type") ?? "").toContain("application/json");
    expect(res.headers.get("mcp-session-id")).toBeNull();
    return res.json().then((payload) => {
      const json = payload as {
        jsonrpc?: string;
        id?: unknown;
        result?: {
          protocolVersion?: string;
          capabilities?: { tools?: unknown };
          serverInfo?: { name?: string };
        };
      };
      expect(json.jsonrpc).toBe("2.0");
      expect(json.id).toBe(1);
      expect(json.result?.protocolVersion).toBe(MCP_PROTOCOL_VERSION);
      expect(json.result?.capabilities).toEqual({ tools: {} });
      expect(json.result?.serverInfo?.name).toBe("terrahash-x402-gateway");
    });
  });

  it("ping returns {}; notifications/initialized is 202 empty", async () => {
    const ping = localFreeMcpResponse({
      method: "ping",
      body: JSON.parse(rpc("ping")) as Record<string, unknown>,
      allowedTools: [],
      requestId: "rid-ping",
    });
    expect(ping.status).toBe(200);
    expect(await ping.json()).toEqual({ jsonrpc: "2.0", id: 1, result: {} });

    const initialized = localFreeMcpResponse({
      method: "notifications/initialized",
      body: { jsonrpc: "2.0", method: "notifications/initialized" },
      allowedTools: [],
      requestId: "rid-inited",
    });
    expect(initialized.status).toBe(202);
    expect(await initialized.text()).toBe("");
    expect(initialized.headers.get("content-type") ?? "").toContain(
      "application/json",
    );
    expect(initialized.headers.get("mcp-session-id")).toBeNull();
  });

  it("tools/list is filtered to allowedTools", async () => {
    const res = localFreeMcpResponse({
      method: "tools/list",
      body: JSON.parse(rpc("tools/list")) as Record<string, unknown>,
      allowedTools: ["get_pool_hashrate", "not-in-snapshot"],
      requestId: "rid-list",
    });
    const payload = (await res.json()) as {
      result?: { tools?: Array<{ name?: string }> };
    };
    expect(payload.result?.tools?.map((tool) => tool.name)).toEqual([
      "get_pool_hashrate",
    ]);
  });

  it("classifies the free handshake set", () => {
    expect(isFreeMcpMethod("initialize")).toBe(true);
    expect(isFreeMcpMethod("tools/call")).toBe(false);
  });
});

describe("overlay handshake via session handler", () => {
  beforeEach(() => {
    resetFreeRateWindowForTests();
  });

  function overlayDeps(onIdp?: () => void, onForward?: () => void) {
    return {
      rows: [btcRow()],
      store: new InMemorySessionStore(),
      forwarder: mockForwarder(onForward),
      idpFor: () => mockIdp(onIdp),
      paymentGate: createChallengeOnlyPaymentGate(),
      sessionSigningKey: SIGNING_KEY,
      allowFreeForward: false as const,
    };
  }

  it("combined Accept on initialize, tools/list, and ping returns 200 JSON", async () => {
    let idpCalls = 0;
    let forwarded = 0;
    const deps = overlayDeps(
      () => {
        idpCalls += 1;
      },
      () => {
        forwarded += 1;
      },
    );
    for (const method of ["initialize", "tools/list", "ping"] as const) {
      const res = await handlePaidSessionRequest(
        new Request("https://worker.test/v1/paid/mcp/btc-insights", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            Accept: COMBINED_ACCEPT,
            "Mcp-Method": method,
          },
          body: rpc(method),
        }),
        `rid-combined-${method}`,
        deps,
      );
      expect(res?.status).toBe(200);
      expect(res?.headers.get("content-type") ?? "").toContain(
        "application/json",
      );
      expect(res?.headers.get("mcp-session-id")).toBeNull();
    }
    expect(idpCalls).toBe(0);
    expect(forwarded).toBe(0);
  });

  it("notifications/initialized returns 202 with an empty body", async () => {
    let idpCalls = 0;
    let forwarded = 0;
    const res = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/btc-insights", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          Accept: COMBINED_ACCEPT,
          "Mcp-Method": "notifications/initialized",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          method: "notifications/initialized",
        }),
      }),
      "rid-initialized",
      overlayDeps(
        () => {
          idpCalls += 1;
        },
        () => {
          forwarded += 1;
        },
      ),
    );
    expect(res?.status).toBe(202);
    expect(await res?.text()).toBe("");
    expect(idpCalls).toBe(0);
    expect(forwarded).toBe(0);
  });

  it("Accept JSON at q=0 with event-stream returns 406", async () => {
    const res = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/btc-insights", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          Accept: "application/json;q=0, text/event-stream",
          "Mcp-Method": "initialize",
        },
        body: rpc("initialize"),
      }),
      "rid-json-q0",
      overlayDeps(),
    );
    expect(res?.status).toBe(406);
    const body = (await res?.json()) as { error?: string };
    expect(body.error).toBe("not_acceptable");
  });

  it("Accept text/event-stream only returns 406", async () => {
    const res = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/btc-insights", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          Accept: "text/event-stream",
          "Mcp-Method": "initialize",
        },
        body: rpc("initialize"),
      }),
      "rid-sse-only",
      overlayDeps(),
    );
    expect(res?.status).toBe(406);
    const body = (await res?.json()) as { error?: string };
    expect(body.error).toBe("not_acceptable");
  });

  it("combined Accept on unpaid tools/call still 402 with call_cap 10", async () => {
    const res = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/btc-insights", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          Accept: COMBINED_ACCEPT,
          "Mcp-Method": "tools/call",
        },
        body: rpc("tools/call"),
      }),
      "rid-call-402",
      overlayDeps(),
    );
    expect(res?.status).toBe(402);
    const body = (await res?.json()) as {
      error?: string;
      session?: { call_cap?: number };
      accepts?: { description?: string };
    };
    expect(body.error).toBe("payment_required");
    expect(body.session?.call_cap).toBe(10);
    expect(body.accepts?.description).toBe(PAID_MCP_BTC_INSIGHTS_DESCRIPTION);
    expect(body.accepts?.description).toContain("10 tool calls");
  });

  it("unknown tool name is still rejected before payment", async () => {
    const res = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/btc-insights", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          Accept: COMBINED_ACCEPT,
          "Mcp-Method": "tools/call",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "execute_payment", arguments: {} },
        }),
      }),
      "rid-allowlist",
      overlayDeps(),
    );
    expect(res?.status).toBe(400);
    const body = (await res?.json()) as {
      jsonrpc?: string;
      id?: number;
      error?: { code?: number; message?: string; data?: { fields?: string[] } };
    };
    expect(body.jsonrpc).toBe("2.0");
    expect(body.id).toBe(1);
    expect(body.error?.code).toBe(-32602);
    expect(body.error?.message).toBe("Unknown tool execute_payment");
    expect(body.error?.data?.fields).toContain("name");
    expect(res?.headers.get("PAYMENT-REQUIRED")).toBeNull();
  });

  it("initialize on the bare path and on ?tool= stays free", async () => {
    const body = JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      method: "initialize",
      params: {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "c", version: "1" },
      },
    });
    for (const url of [
      "https://worker.test/v1/paid/mcp/btc-insights",
      "https://worker.test/v1/paid/mcp/btc-insights?tool=get_network_overview",
    ]) {
      const res = await handlePaidSessionRequest(
        new Request(url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            Accept: COMBINED_ACCEPT,
          },
          body,
        }),
        "rid-init-free",
        overlayDeps(),
      );
      expect(res?.status, url).toBe(200);
      const payload = (await res?.json()) as {
        result?: { serverInfo?: { name?: string } };
      };
      expect(payload.result?.serverInfo?.name).toBe("terrahash-x402-gateway");
    }
  });
});

describe("session of 10 tool calls", () => {
  beforeEach(() => {
    resetFreeRateWindowForTests();
  });

  it("opening tools/call counts as call 1; 11th call is 402", async () => {
    const store = new InMemorySessionStore();
    const deps = {
      rows: [btcRow({ sessionCallCap: 10, sessionRateLimit: 60 })],
      store,
      forwarder: mockForwarder(),
      idpFor: () => mockIdp(),
      paymentGate: createHeaderMockPaymentGate(),
      sessionSigningKey: SIGNING_KEY,
    };
    const open = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/btc-insights", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          Accept: COMBINED_ACCEPT,
          "Mcp-Method": "tools/call",
          "X-Mock-Payment":
            "eip155:84532:0xabc|tx:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa|idem-cap-10",
        },
        body: rpc("tools/call"),
      }),
      "rid-open",
      deps,
    );
    expect(open?.status).toBe(200);
    const token = open?.headers.get(SESSION_TOKEN_HEADER);
    expect(token).toBeTruthy();
    expect(open?.headers.get(SESSION_CALLS_REMAINING_HEADER)).toBe("9");
    expect(open?.headers.get(SESSION_EXPIRES_AT_HEADER)).toMatch(
      /^\d{4}-\d{2}-\d{2}T/,
    );
    const afterOpen = await store.getByIdempotency(
      "idem-cap-10",
      "eip155:84532:0xabc",
      "mcp",
      "btc-insights",
      "$0.01",
    );
    expect(afterOpen?.callCount).toBe(1);
    expect(afterOpen?.callCap).toBe(10);

    for (let n = 2; n <= 10; n += 1) {
      const next = await handlePaidSessionRequest(
        new Request("https://worker.test/v1/paid/mcp/btc-insights", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            Accept: COMBINED_ACCEPT,
            "Mcp-Method": "tools/call",
            [SESSION_TOKEN_HEADER]: token as string,
          },
          body: rpc("tools/call"),
        }),
        `rid-call-${n}`,
        deps,
      );
      expect(next?.status, `call ${n}`).toBe(200);
    }
    const eleventh = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/btc-insights", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          Accept: COMBINED_ACCEPT,
          "Mcp-Method": "tools/call",
          [SESSION_TOKEN_HEADER]: token as string,
        },
        body: rpc("tools/call"),
      }),
      "rid-call-11",
      deps,
    );
    expect(eleventh?.status).toBe(402);
    expect(eleventh?.headers.get("PAYMENT-REQUIRED")).toBeNull();
    const body = (await eleventh?.json()) as {
      error?: string;
      reason?: string;
      session?: { call_cap?: number };
    };
    expect(body.error).toBe("payment_required");
    expect(body.reason).toBe("session_call_cap_reached");
    expect(body.session?.call_cap).toBe(10);
  });

  it("uses the durable store when configured", async () => {
    const store = createInMemoryDurableSessionStore();
    const res = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/btc-insights", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          "X-Mock-Payment":
            "eip155:84532:0xabc|tx:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc|idem-durable",
        },
        body: rpc("tools/call"),
      }),
      "rid-durable",
      {
        rows: [btcRow()],
        store,
        forwarder: mockForwarder(),
        idpFor: () => mockIdp(),
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );
    expect(res?.status).toBe(200);
    const grant = await store.getByIdempotency(
      "idem-durable",
      "eip155:84532:0xabc",
      "mcp",
      "btc-insights",
      "$0.01",
    );
    expect(grant?.callCount).toBe(1);
  });
});

describe("session error codes", () => {
  beforeEach(() => {
    resetFreeRateWindowForTests();
  });

  const TX =
    "tx:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

  function paidDeps(
    store: SessionStore,
    row: PaidRouteRow = btcRow({ sessionCallCap: 10, sessionRateLimit: 60 }),
  ) {
    return {
      rows: [row],
      store,
      forwarder: mockForwarder(),
      idpFor: () => mockIdp(),
      paymentGate: createHeaderMockPaymentGate(),
      sessionSigningKey: SIGNING_KEY,
    };
  }

  function toolsCall(headers: Record<string, string>): Request {
    return new Request("https://worker.test/v1/paid/mcp/btc-insights", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        Accept: COMBINED_ACCEPT,
        "Mcp-Method": "tools/call",
        ...headers,
      },
      body: rpc("tools/call"),
    });
  }

  async function openSession(
    store: SessionStore,
    idem: string,
    row?: PaidRouteRow,
  ): Promise<{ token: string; deps: ReturnType<typeof paidDeps> }> {
    const deps = paidDeps(store, row);
    const res = await handlePaidSessionRequest(
      toolsCall({
        "X-Mock-Payment": `eip155:84532:0xabc|${TX}|${idem}`,
      }),
      `rid-open-${idem}`,
      deps,
    );
    expect(res?.status).toBe(200);
    const token = res?.headers.get(SESSION_TOKEN_HEADER);
    expect(token).toBeTruthy();
    return { token: token as string, deps };
  }

  it("valid token with no grant is 401 session_unknown without PAYMENT-REQUIRED", async () => {
    const claims = buildLayerBClaims({
      payerCaip10: "eip155:84532:0xabc",
      kind: "mcp",
      slug: "btc-insights",
      price: "$0.01",
      settleRef: TX,
      grantId: "missing-grant",
      windowSeconds: 3600,
      cap: 10,
    });
    const token = await signLayerBJwt(claims, SIGNING_KEY);
    const res = await handlePaidSessionRequest(
      toolsCall({ [SESSION_TOKEN_HEADER]: token }),
      "rid-unknown",
      paidDeps(new InMemorySessionStore()),
    );
    expect(res?.status).toBe(401);
    expect(res?.headers.get("PAYMENT-REQUIRED")).toBeNull();
    const body = (await res!.json()) as {
      error?: string;
      calls_remaining?: number;
      expires_at?: string;
    };
    expect(body.error).toBe("session_unknown");
    expect(body.calls_remaining).toBe(0);
    expect(body.expires_at).toBe(new Date(claims.exp * 1000).toISOString());
  });

  it("revoked grant is 401 session_revoked", async () => {
    const store = new InMemorySessionStore();
    const { token, deps } = await openSession(store, "idem-revoked");
    const grant = await store.getByIdempotency(
      "idem-revoked",
      "eip155:84532:0xabc",
      "mcp",
      "btc-insights",
      "$0.01",
    );
    expect(grant).not.toBeNull();
    await store.revoke(grant!.jti);
    const res = await handlePaidSessionRequest(
      toolsCall({ [SESSION_TOKEN_HEADER]: token }),
      "rid-revoked",
      deps,
    );
    expect(res?.status).toBe(401);
    expect(res?.headers.get("PAYMENT-REQUIRED")).toBeNull();
    const body = (await res!.json()) as { error?: string };
    expect(body.error).toBe("session_revoked");
  });

  it("grant price mismatch is 409 session_price_mismatch", async () => {
    const store = new InMemorySessionStore();
    const { token, deps } = await openSession(store, "idem-price");
    const grant = await store.getByIdempotency(
      "idem-price",
      "eip155:84532:0xabc",
      "mcp",
      "btc-insights",
      "$0.01",
    );
    expect(grant).not.toBeNull();
    grant!.price = "$0.02";
    const res = await handlePaidSessionRequest(
      toolsCall({ [SESSION_TOKEN_HEADER]: token }),
      "rid-price",
      deps,
    );
    expect(res?.status).toBe(409);
    expect(res?.headers.get("PAYMENT-REQUIRED")).toBeNull();
    const body = (await res!.json()) as { error?: string };
    expect(body.error).toBe("session_price_mismatch");
  });

  it("route price change on a still-valid token is 409 session_price_mismatch", async () => {
    const store = new InMemorySessionStore();
    const { token } = await openSession(store, "idem-route-price");
    const res = await handlePaidSessionRequest(
      toolsCall({ [SESSION_TOKEN_HEADER]: token }),
      "rid-route-price",
      paidDeps(
        store,
        btcRow({
          sessionCallCap: 10,
          sessionRateLimit: 60,
          price: "$0.02",
        }),
      ),
    );
    expect(res?.status).toBe(409);
    expect(res?.headers.get("PAYMENT-REQUIRED")).toBeNull();
    const body = (await res!.json()) as {
      error?: string;
      calls_remaining?: number;
    };
    expect(body.error).toBe("session_price_mismatch");
    expect(body.calls_remaining).toBe(0);
  });

  it("expired token at a former route price is 402 session_expired", async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const claims = buildLayerBClaims({
      payerCaip10: "eip155:84532:0xabc",
      kind: "mcp",
      slug: "btc-insights",
      price: "$0.01",
      settleRef: TX,
      grantId: "expired-old-price",
      windowSeconds: 10,
      cap: 10,
      nowSec: nowSec - 30,
    });
    const token = await signLayerBJwt(claims, SIGNING_KEY);
    const res = await handlePaidSessionRequest(
      toolsCall({ [SESSION_TOKEN_HEADER]: token }),
      "rid-expired-price",
      paidDeps(
        new InMemorySessionStore(),
        btcRow({
          sessionCallCap: 10,
          sessionRateLimit: 60,
          price: "$0.02",
        }),
      ),
    );
    expect(res?.status).toBe(402);
    const body = (await res!.json()) as { error?: string; reason?: string };
    expect(body.error).toBe("payment_required");
    expect(body.reason).toBe("session_expired");
  });

  it("expired token is 402 with reason session_expired", async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const claims = buildLayerBClaims({
      payerCaip10: "eip155:84532:0xabc",
      kind: "mcp",
      slug: "btc-insights",
      price: "$0.01",
      settleRef: TX,
      grantId: "expired",
      windowSeconds: 10,
      cap: 10,
      nowSec: nowSec - 30,
    });
    const token = await signLayerBJwt(claims, SIGNING_KEY);
    const res = await handlePaidSessionRequest(
      toolsCall({ [SESSION_TOKEN_HEADER]: token }),
      "rid-expired",
      paidDeps(new InMemorySessionStore()),
    );
    expect(res?.status).toBe(402);
    const body = (await res!.json()) as { error?: string; reason?: string };
    expect(body.error).toBe("payment_required");
    expect(body.reason).toBe("session_expired");
  });

  it("invalid signature is 402 with reason session_invalid", async () => {
    const claims = buildLayerBClaims({
      payerCaip10: "eip155:84532:0xabc",
      kind: "mcp",
      slug: "btc-insights",
      price: "$0.01",
      settleRef: TX,
      grantId: "badsig",
      windowSeconds: 3600,
      cap: 10,
    });
    const token = await signLayerBJwt(claims, SIGNING_KEY);
    const tampered = `${token.slice(0, -4)}aaaa`;
    const res = await handlePaidSessionRequest(
      toolsCall({ [SESSION_TOKEN_HEADER]: tampered }),
      "rid-badsig",
      paidDeps(new InMemorySessionStore()),
    );
    expect(res?.status).toBe(402);
    const body = (await res!.json()) as { error?: string; reason?: string };
    expect(body.error).toBe("payment_required");
    expect(body.reason).toBe("session_invalid");
  });

  it("rate limit is 429 session_rate_limited with Retry-After and no extra charge", async () => {
    const store = new InMemorySessionStore();
    const row = btcRow({ sessionCallCap: 10, sessionRateLimit: 1 });
    const { token, deps } = await openSession(store, "idem-rate", row);
    const afterOpen = await store.getByIdempotency(
      "idem-rate",
      "eip155:84532:0xabc",
      "mcp",
      "btc-insights",
      "$0.01",
    );
    expect(afterOpen?.callCount).toBe(1);
    const res = await handlePaidSessionRequest(
      toolsCall({ [SESSION_TOKEN_HEADER]: token }),
      "rid-rate",
      deps,
    );
    expect(res?.status).toBe(429);
    expect(res?.headers.get("Retry-After")).toBeTruthy();
    expect(Number(res?.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect(res?.headers.get("PAYMENT-REQUIRED")).toBeNull();
    const body = (await res!.json()) as { error?: string };
    expect(body.error).toBe("session_rate_limited");
    const afterRate = await store.getByIdempotency(
      "idem-rate",
      "eip155:84532:0xabc",
      "mcp",
      "btc-insights",
      "$0.01",
    );
    expect(afterRate?.callCount).toBe(1);
  });

  it("new payment after call-cap exhaustion opens a fresh grant; same digest does not", async () => {
    const store = new InMemorySessionStore();
    const row = btcRow({ sessionCallCap: 1, sessionRateLimit: 60 });
    const { token, deps } = await openSession(store, "idem-cap-old", row);
    const capped = await handlePaidSessionRequest(
      toolsCall({ [SESSION_TOKEN_HEADER]: token }),
      "rid-cap",
      deps,
    );
    expect(capped?.status).toBe(402);
    const capBody = (await capped!.json()) as { reason?: string };
    expect(capBody.reason).toBe("session_call_cap_reached");

    const replaySame = await handlePaidSessionRequest(
      toolsCall({
        [SESSION_TOKEN_HEADER]: token,
        "X-Mock-Payment": `eip155:84532:0xabc|${TX}|idem-cap-old`,
      }),
      "rid-cap-replay",
      deps,
    );
    expect(replaySame?.status).toBe(402);
    const replayBody = (await replaySame!.json()) as { reason?: string };
    expect(replayBody.reason).toBe("session_call_cap_reached");
    const oldGrant = await store.getByIdempotency(
      "idem-cap-old",
      "eip155:84532:0xabc",
      "mcp",
      "btc-insights",
      "$0.01",
    );
    expect(oldGrant?.callCount).toBe(1);

    const fresh = await handlePaidSessionRequest(
      toolsCall({
        [SESSION_TOKEN_HEADER]: token,
        "X-Mock-Payment": `eip155:84532:0xabc|${TX}|idem-cap-new`,
      }),
      "rid-cap-new",
      deps,
    );
    expect(fresh?.status).toBe(200);
    const newToken = fresh?.headers.get(SESSION_TOKEN_HEADER);
    expect(newToken).toBeTruthy();
    expect(newToken).not.toBe(token);
    expect(fresh?.headers.get(SESSION_CALLS_REMAINING_HEADER)).toBe("0");
    const newGrant = await store.getByIdempotency(
      "idem-cap-new",
      "eip155:84532:0xabc",
      "mcp",
      "btc-insights",
      "$0.01",
    );
    expect(newGrant?.jti).not.toBe(oldGrant?.jti);
    expect(newGrant?.callCount).toBe(1);
  });

  it("ledger unavailable on session reuse is 503 session_ledger_unavailable", async () => {
    const inner = new InMemorySessionStore();
    const { token } = await openSession(inner, "idem-ledger");
    const store: SessionStore = {
      getByJti: async () => {
        throw new SessionStoreUnavailableError("test ledger down");
      },
      getByIdempotency: (...args) => inner.getByIdempotency(...args),
      put: (input) => inner.put(input),
      increment: (...args) => inner.increment(...args),
      release: (...args) => inner.release(...args),
      clearReservation: (...args) => inner.clearReservation(...args),
      revoke: (jti) => inner.revoke(jti),
    };
    const res = await handlePaidSessionRequest(
      toolsCall({ [SESSION_TOKEN_HEADER]: token }),
      "rid-ledger",
      paidDeps(store),
    );
    expect(res?.status).toBe(503);
    expect(res?.headers.get("PAYMENT-REQUIRED")).toBeNull();
    const body = (await res!.json()) as { error?: string };
    expect(body.error).toBe("session_ledger_unavailable");
  });
});

describe("production wrangler durable session ledger", () => {
  it("pins durable backend, SESSION_LEDGER binding, and sqlite migration", () => {
    const production = wranglerJson.env.production;
    expect(production.vars.X402_SESSION_STORE_BACKEND).toBe("durable");
    expect(production.vars.KEYCLOAK_ISSUER).toBe(
      "https://mcp-gateway.rynocrypto.com/realms/mcp-gateway",
    );
    expect(production.vars.KEYCLOAK_TOKEN_URL).toBe(
      "https://mcp-gateway.rynocrypto.com/realms/mcp-gateway/protocol/openid-connect/token",
    );
    expect(production.vars.REGISTRY_GATEWAY_BASE_URL).toBe(
      "https://mcp-gateway.rynocrypto.com",
    );
    expect(production.services).toEqual([
      {
        binding: "REGISTRY_GATEWAY",
        service: "terrahash-registry-gateway-proxy-production",
      },
    ]);
    expect(production.durable_objects.bindings).toEqual([
      { name: "SESSION_LEDGER", class_name: "SessionLedgerDO" },
    ]);
    expect(production.migrations).toEqual([
      {
        tag: "session-ledger-v1",
        new_sqlite_classes: ["SessionLedgerDO"],
      },
    ]);
    expect(production.vars.X402_SETTLE_MODE).toBe("cdp");
    expect(production.vars.X402_PAID_MCP_BTC_INSIGHTS_ENABLED).toBe("true");
    expect(production.vars.X402_PAID_MCP_SESSION_SETTLE_ENABLED).toBe("true");
    expect(production.vars.X402_MAINNET_OPT_IN).toBe("true");
    expect(production.vars.X402_ENTITLEMENT_REPORT_ENABLED).toBe("true");
    expect(production.vars.X402_PRICE).toBe("$0.001");
    expect(production.vars.X402_PRODUCT_PRICE).toBe("$0.01");
    expect(production.vars.X402_PRODUCT_ENABLED).toBe("false");
    const raw = JSON.parse(
      readFileSync(join(here, "../wrangler.json"), "utf8"),
    ) as { vars?: { X402_SESSION_STORE_BACKEND?: string } };
    expect(raw.vars?.X402_SESSION_STORE_BACKEND).toBeUndefined();
  });
});
