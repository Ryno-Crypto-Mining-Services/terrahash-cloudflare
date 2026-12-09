/**
 * Gate 2 re-settle (post #81): bare tools/call without upstream MCP session
 * returns FastMCP 400 → Worker 502. Worker must prime initialize + initialized
 * under the shared Keycloak credential and never expose mcp-session-id.
 */

import { describe, expect, it } from "vitest";
import { RegistryGatewayForwarder } from "../src/upstream/registryGateway";
import {
  MCP_PROTOCOL_VERSION,
  classifyPrimeFetchError,
  isPrimeDeadlineAbort,
  registryHopHeaders,
  shouldPrimeMcpSession,
} from "../src/upstream/mcp-session";
import { REGISTRY_UPSTREAM_ACCEPT } from "../src/upstream/headers";

const PAYMENT_KEY = "test-payment-context-signing-key-32b!!";

describe("MCP session prime (post-#81 tools/call 400)", () => {
  it("primes only mcp tools/call", () => {
    expect(shouldPrimeMcpSession("mcp", "tools/call")).toBe(true);
    expect(shouldPrimeMcpSession("mcp", "initialize")).toBe(false);
    expect(shouldPrimeMcpSession("mcp", "tools/list")).toBe(false);
    expect(shouldPrimeMcpSession("agent", "tools/call")).toBe(false);
    expect(shouldPrimeMcpSession("mcp", null)).toBe(false);
  });

  it("classifies prime fetch errors without echoing messages", () => {
    expect(
      classifyPrimeFetchError(new DOMException("aborted", "AbortError")),
    ).toBe("AbortError");
    // AbortSignal.timeout rejects with TimeoutError — still a deadline abort.
    expect(
      classifyPrimeFetchError(
        new DOMException(
          "The operation was aborted due to timeout",
          "TimeoutError",
        ),
      ),
    ).toBe("AbortError");
    expect(
      classifyPrimeFetchError(new TypeError("Network connection lost.")),
    ).toBe("TypeError");
    expect(classifyPrimeFetchError(new Error("boom"))).toBe("Error");
    expect(classifyPrimeFetchError("string")).toBe("unknown");
  });

  it("treats TimeoutError and signal.aborted as deadline abort", () => {
    const open = new AbortController();
    expect(
      isPrimeDeadlineAbort(
        new DOMException(
          "The operation was aborted due to timeout",
          "TimeoutError",
        ),
        open.signal,
      ),
    ).toBe(true);
    const closed = new AbortController();
    closed.abort();
    expect(
      isPrimeDeadlineAbort(
        new TypeError("Network connection lost."),
        closed.signal,
      ),
    ).toBe(true);
    expect(
      isPrimeDeadlineAbort(
        new TypeError("Network connection lost."),
        open.signal,
      ),
    ).toBe(false);
  });

  it("strips Connection from registry hop headers (Workers ignore it)", () => {
    const base = new Headers({
      Authorization: "Bearer kc",
      Connection: "Keep-Alive",
      "Accept-Encoding": "gzip, br",
    });
    const hop = registryHopHeaders(base, "initialize", {
      includePayment: false,
    });
    expect(hop.get("connection")).toBeNull();
    expect(hop.get("accept")).toBe(REGISTRY_UPSTREAM_ACCEPT);
    expect(hop.get("mcp-method")).toBe("initialize");
  });

  it("does not retry initialize on TypeError (AppSec C1 orphan window)", async () => {
    let initAttempts = 0;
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
        expect(headers.get("connection")).toBeNull();
        if (headers.get("Mcp-Method") === "initialize") {
          initAttempts += 1;
          throw new TypeError("Network connection lost.");
        }
        return new Response("unexpected", { status: 500 });
      },
    });

    const res = await forwarder.forward(
      {
        requestId: "r-no-retry-typeerror",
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
          Connection: "Keep-Alive",
          "Accept-Encoding": "gzip, br",
          "CF-Ray": "test-ray",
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
    expect(initAttempts).toBe(1);
    const body = (await res.json()) as {
      reason?: string;
      upstream_stage?: string;
    };
    expect(body.upstream_stage).toBe("mcp_session_prime");
    expect(body.reason).toBe("MCP initialize upstream unavailable.");
  });

  it("does not retry initialize on non-TypeError exceptions", async () => {
    let initAttempts = 0;
    const forwarder = new RegistryGatewayForwarder({
      baseUrl: "http://127.0.0.1:9",
      paymentAud: "aud",
      signingKey: PAYMENT_KEY,
      fetchImpl: async (_url, init) => {
        const headers = new Headers(init?.headers);
        if ((init?.method ?? "POST").toUpperCase() === "DELETE") {
          return new Response(null, { status: 200 });
        }
        if (headers.get("Mcp-Method") === "initialize") {
          initAttempts += 1;
          throw new Error("application boom");
        }
        return new Response("unexpected", { status: 500 });
      },
    });

    const res = await forwarder.forward(
      {
        requestId: "r-no-retry-error",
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
    expect(initAttempts).toBe(1);
    const body = (await res.json()) as {
      reason?: string;
      upstream_stage?: string;
    };
    expect(body.upstream_stage).toBe("mcp_session_prime");
    expect(body.reason).toBe("MCP initialize upstream unavailable.");
  });

  it("maps AbortSignal.timeout TimeoutError to aborted deadline (not unavailable)", async () => {
    let initAttempts = 0;
    const forwarder = new RegistryGatewayForwarder({
      baseUrl: "http://127.0.0.1:9",
      paymentAud: "aud",
      signingKey: PAYMENT_KEY,
      fetchImpl: async (_url, init) => {
        const headers = new Headers(init?.headers);
        if ((init?.method ?? "POST").toUpperCase() === "DELETE") {
          return new Response(null, { status: 200 });
        }
        if (headers.get("Mcp-Method") === "initialize") {
          initAttempts += 1;
          throw new DOMException(
            "The operation was aborted due to timeout",
            "TimeoutError",
          );
        }
        return new Response("unexpected", { status: 500 });
      },
    });

    const res = await forwarder.forward(
      {
        requestId: "r-timeout-error",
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
    expect(initAttempts).toBe(1);
    const body = (await res.json()) as {
      reason?: string;
      upstream_stage?: string;
    };
    expect(body.upstream_stage).toBe("mcp_session_prime");
    expect(body.reason).toBe("MCP session prime aborted by overall deadline.");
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

  it("notifies onBearerRejected when initialize returns 401 → 424 (Security #87)", async () => {
    let bearerRejected = 0;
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
        if (headers.get("Mcp-Method") === "initialize") {
          return new Response("unauthorized", { status: 401 });
        }
        return new Response("unexpected", { status: 500 });
      },
    });

    const res = await forwarder.forward(
      {
        requestId: "r-prime-401",
        kind: "mcp",
        slug: "btc-insights",
        gatewayPath: "/registry/btc-insights/",
        idpAccessToken: "kc-rejected",
        onBearerRejected: () => {
          bearerRejected += 1;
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

    expect(res.status).toBe(424);
    const body = (await res.json()) as {
      error?: string;
      upstream_stage?: string;
      reason?: string;
    };
    expect(body.upstream_stage).toBe("mcp_session_prime");
    expect(body.error).toBe("registry_forbidden");
    expect(body.reason).toBe("registry_forbidden");
    // Prime maps registry 401 → Worker 424; eviction must still fire.
    expect(bearerRejected).toBe(1);
  });

  it("notifies onBearerRejected when initialize returns 403 (Security #87)", async () => {
    let bearerRejected = 0;
    const forwarder = new RegistryGatewayForwarder({
      baseUrl: "http://127.0.0.1:9",
      paymentAud: "aud",
      signingKey: PAYMENT_KEY,
      fetchImpl: async (_url, init) => {
        const headers = new Headers(init?.headers);
        if ((init?.method ?? "POST").toUpperCase() === "DELETE") {
          return new Response(null, { status: 200 });
        }
        if (headers.get("Mcp-Method") === "initialize") {
          return new Response("forbidden", { status: 403 });
        }
        return new Response("unexpected", { status: 500 });
      },
    });

    const res = await forwarder.forward(
      {
        requestId: "r-prime-403",
        kind: "mcp",
        slug: "btc-insights",
        gatewayPath: "/registry/btc-insights/",
        idpAccessToken: "kc-rejected",
        onBearerRejected: () => {
          bearerRejected += 1;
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

    expect(res.status).toBe(424);
    const body = (await res.json()) as {
      error?: string;
      reason?: string;
    };
    expect(body.error).toBe("registry_forbidden");
    expect(body.reason).toBe("registry_forbidden");
    expect(bearerRejected).toBe(1);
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
