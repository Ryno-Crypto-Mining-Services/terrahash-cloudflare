/**
 * Gate 2 re-settle (post #81): bare tools/call without upstream MCP session
 * returns FastMCP 400 → Worker 502. Worker must prime initialize + initialized
 * under the shared Keycloak credential and never expose mcp-session-id.
 */

import { describe, expect, it } from "vitest";
import { RegistryGatewayForwarder } from "../src/upstream/registryGateway";
import {
  MCP_PROTOCOL_VERSION,
  shouldPrimeMcpSession,
} from "../src/upstream/mcp-session";

const PAYMENT_KEY = "test-payment-context-signing-key-32b!!";

describe("MCP session prime (post-#81 tools/call 400)", () => {
  it("primes only mcp tools/call", () => {
    expect(shouldPrimeMcpSession("mcp", "tools/call")).toBe(true);
    expect(shouldPrimeMcpSession("mcp", "initialize")).toBe(false);
    expect(shouldPrimeMcpSession("mcp", "tools/list")).toBe(false);
    expect(shouldPrimeMcpSession("agent", "tools/call")).toBe(false);
    expect(shouldPrimeMcpSession("mcp", null)).toBe(false);
  });

  it("opens initialize→initialized then attaches mcp-session-id on tools/call", async () => {
    const methods: string[] = [];
    const sessionHeaders: Array<string | null> = [];
    let toolsCallSeen = false;

    const forwarder = new RegistryGatewayForwarder({
      baseUrl: "http://127.0.0.1:9",
      paymentAud: "aud",
      signingKey: PAYMENT_KEY,
      fetchImpl: async (_url, init) => {
        const headers = new Headers(init?.headers);
        const httpMethod = (init?.method ?? "POST").toUpperCase();
        if (httpMethod === "DELETE") {
          return new Response(null, { status: 200 });
        }
        const method = headers.get("Mcp-Method") ?? "";
        methods.push(method);
        sessionHeaders.push(headers.get("mcp-session-id"));
        if (method === "initialize") {
          const raw =
            typeof init?.body === "string"
              ? init.body
              : await new Response(init?.body ?? null).text();
          const body = JSON.parse(raw || "{}") as {
            params?: { protocolVersion?: string };
          };
          expect(body.params?.protocolVersion).toBe(MCP_PROTOCOL_VERSION);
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
                "mcp-session-id": "sess-prime-1",
              },
            },
          );
        }
        if (method === "notifications/initialized") {
          expect(headers.get("mcp-session-id")).toBe("sess-prime-1");
          expect(headers.get("MCP-Protocol-Version")).toBe(
            MCP_PROTOCOL_VERSION,
          );
          expect(headers.get("content-length")).toBeNull();
          return new Response(null, { status: 202 });
        }
        if (method === "tools/call") {
          expect(headers.get("mcp-session-id")).toBe("sess-prime-1");
          expect(headers.get("MCP-Protocol-Version")).toBe(
            MCP_PROTOCOL_VERSION,
          );
          toolsCallSeen = true;
          return new Response(
            JSON.stringify({ jsonrpc: "2.0", id: 1, result: { ok: true } }),
            {
              status: 200,
              headers: {
                "content-type": "application/json",
                "mcp-session-id": "sess-prime-1",
              },
            },
          );
        }
        return new Response("unexpected", { status: 500 });
      },
    });

    const res = await forwarder.forward(
      {
        requestId: "r-prime",
        kind: "mcp",
        slug: "btc-insights",
        gatewayPath: "/registry/btc-insights/",
        idpAccessToken: "kc",
        payment: {
          payer: "eip155:84532:0xabc",
          settleRef: "tx:aa",
          sessionExp: 1_900_000_000,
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
    expect(methods).toEqual([
      "initialize",
      "notifications/initialized",
      "tools/call",
    ]);
    expect(sessionHeaders[0]).toBeNull();
    expect(sessionHeaders[1]).toBe("sess-prime-1");
    expect(sessionHeaders[2]).toBe("sess-prime-1");
    expect(toolsCallSeen).toBe(true);
  });

  it("maps missing upstream mcp-session-id (FastMCP 400 class) to 502", async () => {
    const methods: string[] = [];
    const forwarder = new RegistryGatewayForwarder({
      baseUrl: "http://127.0.0.1:9",
      paymentAud: "aud",
      signingKey: PAYMENT_KEY,
      fetchImpl: async (_url, init) => {
        const headers = new Headers(init?.headers);
        const httpMethod = (init?.method ?? "POST").toUpperCase();
        if (httpMethod === "DELETE") {
          return new Response(null, { status: 200 });
        }
        const method = headers.get("Mcp-Method") ?? "";
        methods.push(method);
        if (method === "initialize") {
          // Session-bearing FastMCP without sticky session / prime failure:
          // initialize 200 but no session id, or a bare tools/call 400.
          return new Response("{}", {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (method === "tools/call") {
          return new Response("Bad Request", { status: 400 });
        }
        return new Response("unexpected", { status: 500 });
      },
    });

    const res = await forwarder.forward(
      {
        requestId: "r-no-sess",
        kind: "mcp",
        slug: "btc-insights",
        gatewayPath: "/registry/btc-insights/",
        idpAccessToken: "kc",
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

    expect(res.status).toBe(502);
    const body = (await res.json()) as {
      error?: string;
      reason?: string;
      upstream_stage?: string;
    };
    expect(body.error).toBe("upstream_error");
    expect(body.upstream_stage).toBe("mcp_session_prime");
    expect(body.reason).toMatch(/mcp-session-id/i);
    expect(methods).toEqual(["initialize"]);
  });

  it("does not prime when body is not tools/call and header is absent", async () => {
    let hits = 0;
    const forwarder = new RegistryGatewayForwarder({
      baseUrl: "http://127.0.0.1:9",
      paymentAud: "aud",
      signingKey: PAYMENT_KEY,
      fetchImpl: async () => {
        hits += 1;
        return new Response("{}", { status: 200 });
      },
    });
    const res = await forwarder.forward(
      {
        requestId: "r-no-method",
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
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "ping",
        }),
      }),
    );
    expect(res.status).toBe(200);
    expect(hits).toBe(1);
  });

  it("primes from JSON-RPC body.method when Mcp-Method header is absent", async () => {
    const methods: string[] = [];
    const forwarder = new RegistryGatewayForwarder({
      baseUrl: "http://127.0.0.1:9",
      paymentAud: "aud",
      signingKey: PAYMENT_KEY,
      fetchImpl: async (_url, init) => {
        const headers = new Headers(init?.headers);
        const httpMethod = (init?.method ?? "POST").toUpperCase();
        if (httpMethod === "DELETE") {
          return new Response(null, { status: 200 });
        }
        methods.push(headers.get("Mcp-Method") ?? "");
        if (headers.get("Mcp-Method") === "initialize") {
          return new Response("{}", {
            status: 200,
            headers: { "mcp-session-id": "sess-body" },
          });
        }
        if (headers.get("Mcp-Method") === "notifications/initialized") {
          return new Response(null, { status: 202 });
        }
        return new Response("{}", { status: 200 });
      },
    });
    const res = await forwarder.forward(
      {
        requestId: "r-body-prime",
        kind: "mcp",
        slug: "btc-insights",
        gatewayPath: "/registry/btc-insights/",
        idpAccessToken: "kc",
      },
      new Request("https://worker.test/v1/paid/mcp/btc-insights", {
        method: "POST",
        headers: {
          Accept: "application/json",
          "content-type": "application/json",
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
    expect(methods[0]).toBe("initialize");
    expect(methods).toContain("tools/call");
  });
});
