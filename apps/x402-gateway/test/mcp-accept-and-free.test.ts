import { describe, expect, it, beforeEach } from "vitest";
import { acceptsJson } from "../src/mcp-method";
import {
  BTC_INSIGHTS_TOOL_SNAPSHOT,
  toolsForAllowlist,
} from "../src/mcp-free-responses";
import { resolveWorkerSessionStore } from "../src/session-runtime";
import type { WorkerEnv } from "../src/env";
import {
  createHeaderMockPaymentGate,
  handlePaidSessionRequest,
  resetFreeRateWindowForTests,
} from "../src/session-handler";
import { KeycloakClientCredentials } from "../src/idp/keycloak";
import { InMemorySessionStore } from "../src/session-store";
import { createInMemoryDurableSessionStore } from "../src/durable-session-store";
import type { PaidRouteRow } from "../src/paid-routes";
import type { UpstreamForwarder } from "../src/upstream/types";
import { SESSION_TOKEN_HEADER } from "../src/upstream/headers";
import { verifyLayerBJwt } from "../src/layer-b-jwt";
import paidRoutesJson from "../config/paid-routes.json";
import wranglerJson from "../wrangler.json";

const SIGNING_KEY = "test-session-signing-key-not-a-secret-for-ci";

function btcRow(overrides: Partial<PaidRouteRow> = {}): PaidRouteRow {
  const checked = paidRoutesJson.find((row) => row.slug === "btc-insights");
  if (!checked) {
    throw new Error("btc-insights row missing");
  }
  return {
    ...(checked as PaidRouteRow),
    enabled: true,
    sessionRateLimit: 100,
    ...overrides,
  };
}

function mockIdp(onMint?: () => void): KeycloakClientCredentials {
  return new KeycloakClientCredentials({
    tokenUrl: "http://127.0.0.1:9/token",
    kind: "mcp",
    scope: "mcp-servers-restricted/btc-insights",
    clientSecret: "dummy",
    fetchImpl: async () => {
      onMint?.();
      return new Response(
        JSON.stringify({ access_token: "kc-token", expires_in: 300 }),
        { status: 200 },
      );
    },
  });
}

function countingForwarder(counter: { calls: number }): UpstreamForwarder {
  return {
    forward: async () => {
      counter.calls += 1;
      return new Response("{}", {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  };
}

function rpc(method: string, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method,
    ...extra,
  });
}

describe("acceptsJson", () => {
  it("allows absent, blank, and JSON-compatible Accept values", () => {
    expect(acceptsJson(null)).toBe(true);
    expect(acceptsJson("")).toBe(true);
    expect(acceptsJson("   ")).toBe(true);
    expect(acceptsJson("application/json")).toBe(true);
    expect(acceptsJson("application/json; charset=utf-8")).toBe(true);
    expect(acceptsJson("APPLICATION/JSON")).toBe(true);
    expect(acceptsJson("application/*")).toBe(true);
    expect(acceptsJson("*/*")).toBe(true);
    expect(acceptsJson("application/json, text/event-stream")).toBe(true);
    expect(acceptsJson("text/event-stream, application/json;q=0.8")).toBe(true);
  });

  it("rejects Accept values that offer no JSON-compatible type", () => {
    expect(acceptsJson("text/event-stream")).toBe(false);
    expect(acceptsJson("text/html")).toBe(false);
    expect(acceptsJson("application/json;q=0")).toBe(false);
    expect(acceptsJson("application/json;q=0, text/event-stream")).toBe(false);
    expect(acceptsJson("application/x-ndjson")).toBe(false);
  });
});

describe("btc-insights tools/list snapshot", () => {
  it("matches allowedTools exactly", () => {
    const allowed = paidRoutesJson.find(
      (row) => row.slug === "btc-insights",
    )?.allowedTools;
    expect(allowed).toBeTruthy();
    expect(BTC_INSIGHTS_TOOL_SNAPSHOT.map((tool) => tool.name)).toEqual(
      allowed,
    );
    expect(toolsForAllowlist(allowed).map((tool) => tool.name)).toEqual(
      allowed,
    );
    expect(
      BTC_INSIGHTS_TOOL_SNAPSHOT.some(
        (tool) =>
          tool.name === "get_asset_status" ||
          tool.name === "set_asset_maintenance",
      ),
    ).toBe(false);
    for (const tool of BTC_INSIGHTS_TOOL_SNAPSHOT) {
      expect(tool.description.length).toBeGreaterThan(0);
      expect(tool.inputSchema.type).toBe("object");
    }
  });
});

describe("local MCP handshake", () => {
  beforeEach(() => {
    resetFreeRateWindowForTests();
  });

  async function freeCall(
    method: string,
    accept: string | null,
    extra: Record<string, unknown> = {},
  ) {
    const forwarded = { calls: 0 };
    let idpCalls = 0;
    const headers: Record<string, string> = {
      "content-type": "application/json",
      "Mcp-Method": method,
      "CF-Connecting-IP": `198.51.100.${method.length}`,
    };
    if (accept !== null) {
      headers.Accept = accept;
    }
    const res = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/btc-insights", {
        method: "POST",
        headers,
        body: rpc(method, extra),
      }),
      `rid-${method}`,
      {
        rows: [btcRow()],
        store: new InMemorySessionStore(),
        forwarder: countingForwarder(forwarded),
        idpFor: () =>
          mockIdp(() => {
            idpCalls += 1;
          }),
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
        allowFreeForward: false,
      },
    );
    return { res, forwarded: forwarded.calls, idpCalls };
  }

  it("answers initialize, tools/list, and ping with JSON for combined Accept", async () => {
    const accept = "application/json, text/event-stream";
    const initialize = await freeCall("initialize", accept, {
      params: { protocolVersion: "2025-06-18" },
    });
    expect(initialize.res?.status).toBe(200);
    expect(initialize.res?.headers.get("content-type") ?? "").toContain(
      "application/json",
    );
    expect(initialize.res?.headers.get("mcp-session-id")).toBeNull();
    const initBody = (await initialize.res?.json()) as {
      result?: {
        protocolVersion?: string;
        capabilities?: { tools?: unknown };
        serverInfo?: { name?: string };
      };
    };
    expect(initBody.result?.protocolVersion).toBe("2025-06-18");
    expect(initBody.result?.capabilities).toEqual({ tools: {} });
    expect(initBody.result?.serverInfo?.name).toBe("terrahash-x402-gateway");
    expect(initialize.forwarded).toBe(0);
    expect(initialize.idpCalls).toBe(0);

    const listed = await freeCall("tools/list", accept);
    expect(listed.res?.status).toBe(200);
    expect(listed.res?.headers.get("content-type") ?? "").toContain(
      "application/json",
    );
    const listBody = (await listed.res?.json()) as {
      result?: { tools?: Array<{ name: string }> };
    };
    expect(listBody.result?.tools?.map((tool) => tool.name)).toEqual(
      btcRow().allowedTools,
    );
    expect(listed.forwarded).toBe(0);
    expect(listed.idpCalls).toBe(0);

    const ping = await freeCall("ping", accept);
    expect(ping.res?.status).toBe(200);
    expect(ping.res?.headers.get("content-type") ?? "").toContain(
      "application/json",
    );
    const pingBody = (await ping.res?.json()) as { result?: unknown };
    expect(pingBody.result).toEqual({});
    expect(ping.forwarded).toBe(0);
    expect(ping.idpCalls).toBe(0);
  });

  it("returns 202 with an empty body for notifications/initialized", async () => {
    const note = await freeCall("notifications/initialized", null);
    expect(note.res?.status).toBe(202);
    expect(await note.res?.text()).toBe("");
    expect(note.forwarded).toBe(0);
    expect(note.idpCalls).toBe(0);
  });

  it("returns 406 when Accept is text/event-stream only", async () => {
    const rejected = await freeCall("initialize", "text/event-stream");
    expect(rejected.res?.status).toBe(406);
    expect(rejected.res?.headers.get("content-type") ?? "").toContain(
      "application/json",
    );
    const body = (await rejected.res?.json()) as { error?: string };
    expect(body.error).toBe("not_acceptable");
    expect(rejected.forwarded).toBe(0);
    expect(rejected.idpCalls).toBe(0);
  });
});

describe("session call cap of 10", () => {
  it("counts the opening call and returns 402 on the 11th call", async () => {
    resetFreeRateWindowForTests();
    const store = new InMemorySessionStore();
    const row = btcRow({ sessionCallCap: 10, sessionRateLimit: 100 });
    const deps = {
      rows: [row],
      store,
      forwarder: countingForwarder({ calls: 0 }),
      idpFor: () => mockIdp(),
      paymentGate: createHeaderMockPaymentGate(),
      sessionSigningKey: SIGNING_KEY,
    };
    const callBody = rpc("tools/call", {
      params: { name: "get_network_overview", arguments: {} },
    });

    const unpaid = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/btc-insights", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          Accept: "application/json, text/event-stream",
          "Mcp-Method": "tools/call",
        },
        body: callBody,
      }),
      "rid-unpaid-cap",
      deps,
    );
    expect(unpaid?.status).toBe(402);
    const unpaidBody = (await unpaid?.json()) as {
      accepts?: { description?: string };
      session?: { call_cap?: number };
    };
    expect(unpaidBody.session?.call_cap).toBe(10);
    expect(unpaidBody.accepts?.description ?? "").toContain("10 tool calls");

    const open = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/btc-insights", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          "X-Mock-Payment":
            "eip155:84532:0xabc|tx:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc|idem-cap-10",
        },
        body: callBody,
      }),
      "rid-open-cap",
      deps,
    );
    expect(open?.status).toBe(200);
    const token = open?.headers.get(SESSION_TOKEN_HEADER);
    expect(token).toBeTruthy();
    const claims = await verifyLayerBJwt(token!, SIGNING_KEY, {
      kind: "mcp",
      slug: "btc-insights",
      price: "$0.01",
    });
    expect(claims.ok).toBe(true);
    if (!claims.ok) {
      return;
    }
    const opened = await store.getByJti(claims.claims.jti);
    expect(opened?.callCount).toBe(1);
    expect(opened?.callCap).toBe(10);

    for (let i = 2; i <= 10; i += 1) {
      const next = await handlePaidSessionRequest(
        new Request("https://worker.test/v1/paid/mcp/btc-insights", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "Mcp-Method": "tools/call",
            [SESSION_TOKEN_HEADER]: token!,
          },
          body: callBody,
        }),
        `rid-call-${i}`,
        deps,
      );
      expect(next?.status).toBe(200);
    }
    const afterTen = await store.getByJti(claims.claims.jti);
    expect(afterTen?.callCount).toBe(10);

    const eleventh = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/btc-insights", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          [SESSION_TOKEN_HEADER]: token!,
        },
        body: callBody,
      }),
      "rid-call-11",
      deps,
    );
    expect(eleventh?.status).toBe(402);
  });

  it("still enforces the tool allowlist", async () => {
    const forwarded = { calls: 0 };
    const res = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/btc-insights", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          "X-Mock-Payment":
            "eip155:84532:0xabc|tx:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd|idem-allow",
        },
        body: rpc("tools/call", {
          params: { name: "set_asset_maintenance", arguments: {} },
        }),
      }),
      "rid-allowlist",
      {
        rows: [btcRow()],
        store: new InMemorySessionStore(),
        forwarder: countingForwarder(forwarded),
        idpFor: () => mockIdp(),
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );
    expect(res?.status).toBe(400);
    expect(forwarded.calls).toBe(0);
  });
});

describe("durable session store selection", () => {
  it("uses the durable store when configured with a binding", async () => {
    const durable = createInMemoryDurableSessionStore();
    void durable;
    const resolved = resolveWorkerSessionStore({
      X402_SESSION_STORE_BACKEND: "durable",
      SESSION_LEDGER: {
        idFromName: (name: string) => ({ toString: () => name }),
        get: () => ({}),
      },
    } as unknown as WorkerEnv);
    expect(resolved.backend).toBe("durable");
    expect(resolved.durableUnreachable).toBe(false);
  });

  it("fails closed when durable is configured without a binding", async () => {
    const resolved = resolveWorkerSessionStore({
      X402_SESSION_STORE_BACKEND: "durable",
    } as unknown as WorkerEnv);
    expect(resolved.backend).toBe("durable");
    expect(resolved.durableUnreachable).toBe(true);
  });

  it("declares the production durable binding and live paid-route vars", () => {
    const production = wranglerJson.env.production;
    expect(production.vars.X402_SESSION_STORE_BACKEND).toBe("durable");
    expect(production.vars.X402_SETTLE_MODE).toBe("cdp");
    expect(production.vars.X402_PAID_MCP_BTC_INSIGHTS_ENABLED).toBe("true");
    expect(production.vars.X402_PAID_MCP_SESSION_SETTLE_ENABLED).toBe("true");
    expect(production.vars.X402_MAINNET_OPT_IN).toBe("true");
    expect(production.vars.X402_ENTITLEMENT_REPORT_ENABLED).toBe("true");
    expect(production.vars.X402_PRICE).toBe("$0.001");
    expect(production.vars.X402_PRODUCT_PRICE).toBe("$0.01");
    expect(production.vars.X402_PRODUCT_ENABLED).toBe("false");
    expect(production.durable_objects.bindings[0]).toEqual({
      name: "SESSION_LEDGER",
      class_name: "SessionLedgerDO",
    });
    expect(wranglerJson.vars.X402_SETTLE_MODE).toBe("stub");
    expect("X402_SESSION_STORE_BACKEND" in wranglerJson.vars).toBe(false);
  });
});
