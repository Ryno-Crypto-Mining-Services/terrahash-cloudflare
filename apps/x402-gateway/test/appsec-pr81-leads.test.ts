/**
 * CISO AppSec leads for PR #81 (Gate 2 Accept rewrite).
 * Lead 1: SSE must not reach public clients after dual Accept rewrite.
 * Lead 2: upstream_status must not appear in client JSON.
 */
import { describe, expect, it, beforeEach } from "vitest";
import { KeycloakClientCredentials } from "../src/idp/keycloak";
import {
  createHeaderMockPaymentGate,
  handlePaidSessionRequest,
  resetFreeRateWindowForTests,
} from "../src/session-handler";
import { InMemorySessionStore } from "../src/session-store";
import {
  REGISTRY_UPSTREAM_ACCEPT,
  SESSION_TOKEN_HEADER,
  applyRegistryUpstreamAccept,
  isStreamingUpstreamContentType,
} from "../src/upstream/headers";
import { RegistryGatewayForwarder } from "../src/upstream/registryGateway";
import type { UpstreamForwarder } from "../src/upstream/types";
import type { PaidRouteRow } from "../src/paid-routes";

const SIGNING_KEY = "test-session-signing-key-not-a-secret-for-ci";
const PAYMENT_KEY = "test-payment-context-key";

const SSE_BODY =
  'data: {"jsonrpc":"2.0","id":1,"result":{"ok":true}}\n\n' +
  'data: {"jsonrpc":"2.0","method":"notifications/progress"}\n\n';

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
  handler: () => Response | Promise<Response>,
): UpstreamForwarder {
  return { forward: async () => handler() };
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

function sseResponse(): Response {
  return new Response(SSE_BODY, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

describe("PR #81 Lead 1 — streaming policy bypass", () => {
  beforeEach(() => {
    resetFreeRateWindowForTests();
  });

  it("detects SSE / NDJSON content types", () => {
    expect(isStreamingUpstreamContentType("text/event-stream")).toBe(true);
    expect(
      isStreamingUpstreamContentType("text/event-stream; charset=utf-8"),
    ).toBe(true);
    expect(isStreamingUpstreamContentType("application/x-ndjson")).toBe(true);
    expect(isStreamingUpstreamContentType("application/json")).toBe(false);
    expect(isStreamingUpstreamContentType(null)).toBe(false);
  });

  it("registry rewrite still advertises dual Accept for FastMCP", async () => {
    let accept = "";
    const forwarder = new RegistryGatewayForwarder({
      baseUrl: "http://127.0.0.1:9",
      paymentAud: "aud",
      signingKey: PAYMENT_KEY,
      fetchImpl: async (_url, init) => {
        accept = new Headers(init?.headers).get("accept") ?? "";
        return new Response("{}", {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    });
    const headers = new Headers({ Accept: "application/json" });
    applyRegistryUpstreamAccept(headers);
    expect(headers.get("Accept")).toBe(REGISTRY_UPSTREAM_ACCEPT);

    await forwarder.forward(
      {
        requestId: "r-accept",
        kind: "mcp",
        slug: "dummy-fixture",
        gatewayPath: "/dummy-fixture",
        idpAccessToken: "kc",
      },
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          Accept: "application/json",
          "content-type": "application/json",
        },
        body: "{}",
      }),
    );
    expect(accept).toBe(REGISTRY_UPSTREAM_ACCEPT);
  });

  it("paid tools/call passes application/json upstream through as 200", async () => {
    const jsonUpstream = new Response(
      JSON.stringify({ jsonrpc: "2.0", id: 1, result: { source: "json" } }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
    const res = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          Accept: "application/json",
          "Mcp-Method": "tools/call",
          "X-Mock-Payment":
            "eip155:84532:0xabc|tx:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd|idem-json-paid",
        },
        body: rpc("tools/call"),
      }),
      "rid-json-paid",
      {
        rows: [enabledRow()],
        store: new InMemorySessionStore(),
        forwarder: mockForwarder(() => jsonUpstream),
        idpFor: () => mockIdp(),
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );
    expect(res?.status).toBe(200);
    expect(res?.headers.get(SESSION_TOKEN_HEADER)).toBeTruthy();
    const body = (await res?.json()) as { result?: { source?: string } };
    expect(body.result?.source).toBe("json");
  });

  it("paid tools/call coerces single-event SSE to JSON for Accept json", async () => {
    const single = new Response(
      'data: {"jsonrpc":"2.0","id":1,"result":{"ok":true}}\n\n',
      { status: 200, headers: { "content-type": "text/event-stream" } },
    );
    const res = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          Accept: "application/json",
          "Mcp-Method": "tools/call",
          "X-Mock-Payment":
            "eip155:84532:0xabc|tx:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd|idem-sse-paid-single",
        },
        body: rpc("tools/call"),
      }),
      "rid-sse-paid-single",
      {
        rows: [enabledRow()],
        store: new InMemorySessionStore(),
        forwarder: mockForwarder(() => single),
        idpFor: () => mockIdp(),
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );

    expect(res?.status).toBe(200);
    const ct = res?.headers.get("content-type") ?? "";
    expect(ct.includes("text/event-stream")).toBe(false);
    expect(ct.includes("application/json")).toBe(true);
    expect(res?.headers.get(SESSION_TOKEN_HEADER)).toBeTruthy();
    const body = (await res?.json()) as {
      jsonrpc?: string;
      result?: { ok?: boolean };
      error?: string;
    };
    expect(body.jsonrpc).toBe("2.0");
    expect(body.result?.ok).toBe(true);
    expect(body.error).toBeUndefined();
  });

  it("paid tools/call rejects multi-event SSE with session for Accept json", async () => {
    const res = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          Accept: "application/json",
          "Mcp-Method": "tools/call",
          "X-Mock-Payment":
            "eip155:84532:0xabc|tx:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd|idem-sse-paid",
        },
        body: rpc("tools/call"),
      }),
      "rid-sse-paid",
      {
        rows: [enabledRow()],
        store: new InMemorySessionStore(),
        forwarder: mockForwarder(sseResponse),
        idpFor: () => mockIdp(),
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );

    expect(res?.status).toBe(502);
    const ct = res?.headers.get("content-type") ?? "";
    expect(ct.includes("text/event-stream")).toBe(false);
    expect(ct.includes("application/json")).toBe(true);
    expect(res?.headers.get(SESSION_TOKEN_HEADER)).toBeTruthy();
    const body = (await res?.json()) as {
      error?: string;
      session_issued?: boolean;
      upstream_stage?: string;
      reason?: string;
    };
    expect(body.error).toBe("upstream_error");
    expect(body.session_issued).toBe(true);
    expect(body.upstream_stage).toBe("upstream_sse_policy");
    expect(body.reason).toBe("sse_multi_event");
  });

  it("free tools/list does not proxy SSE under allowFreeForward", async () => {
    const res = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          Accept: "application/json",
          "Mcp-Method": "tools/list",
        },
        body: rpc("tools/list"),
      }),
      "rid-sse-free",
      {
        rows: [enabledRow()],
        store: new InMemorySessionStore(),
        forwarder: mockForwarder(sseResponse),
        idpFor: () => mockIdp(),
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
        allowFreeForward: true,
      },
    );

    expect(res?.status).toBe(502);
    expect(res?.headers.get("content-type") ?? "").toContain(
      "application/json",
    );
    expect(res?.headers.get(SESSION_TOKEN_HEADER)).toBeNull();
    const body = (await res?.json()) as {
      error?: string;
      session_issued?: boolean;
      upstream_stage?: string;
      reason?: string;
    };
    expect(body.error).toBe("upstream_error");
    expect(body.session_issued).toBeUndefined();
    expect(body.upstream_stage).toBe("upstream_sse_policy");
    expect(body.reason).toBe("sse_multi_event");
  });
});

describe("PR #81 Lead 2 — upstream_status disclosure", () => {
  beforeEach(() => {
    resetFreeRateWindowForTests();
  });

  for (const status of [401, 403, 500, 504] as const) {
    it(`paid open path omits upstream_status when registry returns ${status}`, async () => {
      const res = await handlePaidSessionRequest(
        new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            Accept: "application/json",
            "Mcp-Method": "tools/call",
            "X-Mock-Payment": `eip155:84532:0xabc|tx:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee|idem-up-${status}`,
          },
          body: rpc("tools/call"),
        }),
        `rid-up-${status}`,
        {
          rows: [enabledRow()],
          store: new InMemorySessionStore(),
          forwarder: mockForwarder(
            () =>
              new Response(JSON.stringify({ error: "denied" }), {
                status,
                headers: { "content-type": "application/json" },
              }),
          ),
          idpFor: () => mockIdp(),
          paymentGate: createHeaderMockPaymentGate(),
          sessionSigningKey: SIGNING_KEY,
        },
      );

      // Q5: verify→registry→settle — authz deny is 424; other ≥400 is 502.
      // No session/settle when the opening registry hop fails.
      const forbidden = status === 401 || status === 403;
      expect(res?.status).toBe(forbidden ? 424 : 502);
      expect(res?.headers.get(SESSION_TOKEN_HEADER)).toBeNull();
      const body = (await res?.json()) as Record<string, unknown>;
      expect(body.error).toBe(
        forbidden ? "registry_forbidden" : "upstream_error",
      );
      expect(body.session_issued).toBeUndefined();
      expect(body.upstream_status).toBeUndefined();
      expect(JSON.stringify(body)).not.toMatch(
        new RegExp(`"upstream_status"\\s*:\\s*${status}`),
      );
    });
  }

  for (const status of [401, 403] as const) {
    it(`session reuse maps registry ${status} to 424 with session_issued`, async () => {
      const store = new InMemorySessionStore();
      let upstreamCalls = 0;
      const forwarder = mockForwarder(() => {
        upstreamCalls += 1;
        if (upstreamCalls === 1) {
          return new Response(
            JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }),
            {
              status: 200,
              headers: { "content-type": "application/json" },
            },
          );
        }
        return new Response(JSON.stringify({ error: "denied" }), {
          status,
          headers: { "content-type": "application/json" },
        });
      });

      const open = await handlePaidSessionRequest(
        new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            Accept: "application/json",
            "Mcp-Method": "tools/call",
            "X-Mock-Payment": `eip155:84532:0xabc|tx:ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff|idem-reuse-${status}`,
          },
          body: rpc("tools/call"),
        }),
        `rid-open-${status}`,
        {
          rows: [enabledRow()],
          store,
          forwarder,
          idpFor: () => mockIdp(),
          paymentGate: createHeaderMockPaymentGate(),
          sessionSigningKey: SIGNING_KEY,
        },
      );
      expect(open?.status).toBe(200);
      const token = open?.headers.get(SESSION_TOKEN_HEADER);
      expect(token).toBeTruthy();

      const reuse = await handlePaidSessionRequest(
        new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            Accept: "application/json",
            "Mcp-Method": "tools/call",
            [SESSION_TOKEN_HEADER]: token!,
          },
          body: rpc("tools/call"),
        }),
        `rid-reuse-${status}`,
        {
          rows: [enabledRow()],
          store,
          forwarder,
          idpFor: () => mockIdp(),
          paymentGate: createHeaderMockPaymentGate(),
          sessionSigningKey: SIGNING_KEY,
        },
      );

      expect(reuse?.status).toBe(424);
      expect(reuse?.headers.get(SESSION_TOKEN_HEADER)).toBe(token);
      const body = (await reuse?.json()) as Record<string, unknown>;
      expect(body.error).toBe("registry_forbidden");
      expect(body.session_issued).toBe(true);
      expect(body.upstream_status).toBeUndefined();
    });
  }
});
