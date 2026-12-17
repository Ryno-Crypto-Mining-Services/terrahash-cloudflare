/**
 * Worker-level SELF.fetch coverage for staging btc-insights opt-in wiring.
 * Unit tests already cover overlay helpers; this proves index.ts applies the
 * flag + Sepolia/CDP allowlist and challenge-only gate end-to-end.
 */

import { SELF } from "cloudflare:test";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { MCP_GATEWAY_WEB_OBO_SUBJECT_SCOPE } from "../src/idp/keycloak";
import { resetKeycloakClientCacheForTests } from "../src/index";

const TOKEN_URL =
  "http://127.0.0.1:9/realms/mcp-gateway/protocol/openid-connect/token";

type TokenProbe = {
  grantType: string | null;
  clientId: string | null;
  scope: string | null;
};

describe("x402 gateway Worker (staging paid MCP btc-insights)", () => {
  const originalFetch = globalThis.fetch;
  let tokenProbes: TokenProbe[] = [];

  beforeAll(() => {
    globalThis.fetch = (async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> => {
      const url = String(input instanceof Request ? input.url : input);
      if (url === TOKEN_URL || url.startsWith("http://127.0.0.1:9/")) {
        if (url.includes("/token") || url === TOKEN_URL) {
          const rawBody =
            typeof init?.body === "string"
              ? init.body
              : init?.body instanceof URLSearchParams
                ? init.body.toString()
                : "";
          const params = new URLSearchParams(rawBody);
          tokenProbes.push({
            grantType: params.get("grant_type"),
            clientId: params.get("client_id"),
            scope: params.get("scope"),
          });
          return Response.json({
            access_token: "test-kc-access-token",
            expires_in: 300,
            token_type: "Bearer",
          });
        }
        return new Response("unexpected upstream", { status: 500 });
      }
      return originalFetch(input, init);
    }) as typeof fetch;
  });

  beforeEach(() => {
    tokenProbes = [];
    resetKeycloakClientCacheForTests();
  });

  afterAll(() => {
    globalThis.fetch = originalFetch;
    resetKeycloakClientCacheForTests();
  });

  it("POST /v1/paid/mcp/btc-insights returns 402 after IdP mint (challenge-only)", async () => {
    expect(tokenProbes).toHaveLength(0);

    const response = await SELF.fetch(
      "https://worker.test/v1/paid/mcp/btc-insights",
      {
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
      },
    );

    // Mint-before-payment: Keycloak token probe must happen before 402.
    expect(tokenProbes).toHaveLength(1);
    expect(tokenProbes[0]?.grantType).toBe("client_credentials");
    expect(tokenProbes[0]?.clientId).toBe("x402-worker-mcp");
    expect(tokenProbes[0]?.scope).toBe(
      `mcp-servers-restricted/btc-insights ${MCP_GATEWAY_WEB_OBO_SUBJECT_SCOPE}`,
    );

    expect(response.status).toBe(402);
    const body = (await response.json()) as {
      error?: string;
      accepts?: { price?: string; network?: string; resource?: string };
    };
    expect(body.error).toBe("payment_required");
    expect(body.accepts?.resource).toBe("/v1/paid/mcp/btc-insights");
    expect(body.accepts?.network).toBe("eip155:84532");
    expect(body.accepts?.price).toBe("$0.005");
    expect(response.headers.get("X-Request-ID")).toBeTruthy();
  });

  it("empty POST /v1/paid/mcp/btc-insights returns 402 without IdP mint", async () => {
    expect(tokenProbes).toHaveLength(0);

    const response = await SELF.fetch(
      "https://worker.test/v1/paid/mcp/btc-insights",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "",
      },
    );

    expect(tokenProbes).toHaveLength(0);
    expect(response.status).toBe(402);
    const body = (await response.json()) as {
      error?: string;
      accepts?: { price?: string; network?: string; resource?: string };
    };
    expect(body.error).toBe("payment_required");
    expect(body.accepts?.resource).toBe("/v1/paid/mcp/btc-insights");
    expect(body.accepts?.network).toBe("eip155:84532");
    expect(body.accepts?.price).toBe("$0.005");
    expect(response.headers.get("X-Request-ID")).toBeTruthy();
  });

  it("returns 404 for paid MCP on workers.dev and does not mint", async () => {
    const response = await SELF.fetch(
      "https://terrahash-x402-gateway-production.elvis-nuno.workers.dev/v1/paid/mcp/btc-insights",
      {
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
      },
    );
    expect(response.status).toBe(404);
    expect(response.headers.get("PAYMENT-REQUIRED")).toBeNull();
    expect(response.headers.get("payment-required")).toBeNull();
    expect(await response.text()).not.toContain("bazaar");
    expect(tokenProbes).toHaveLength(0);

    const mixedCase = await SELF.fetch(
      "https://terrahash-x402-gateway-production.elvis-nuno.workers.dev/V1/PAID/mcp/btc-insights",
      {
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
      },
    );
    expect(mixedCase.status).toBe(404);
    expect(mixedCase.headers.get("PAYMENT-REQUIRED")).toBeNull();
    expect(tokenProbes).toHaveLength(0);

    const brand = await SELF.fetch(
      "https://x402.rynocrypto.com/v1/paid/mcp/btc-insights",
      { method: "GET" },
    );
    expect(brand.status).toBe(402);
  });

  it("GET /v1/paid/mcp/btc-insights returns 402 without an IdP mint", async () => {
    const response = await SELF.fetch(
      "https://worker.test/v1/paid/mcp/btc-insights",
      { method: "GET" },
    );
    expect(response.status).toBe(402);
    const body = (await response.json()) as { error?: string };
    expect(body.error).toBe("payment_required");
    expect(tokenProbes).toHaveLength(0);
  });

  it("keeps other disabled paid MCP rows 404 under the same staging pin", async () => {
    const response = await SELF.fetch(
      "https://worker.test/v1/paid/mcp/dummy-fixture",
      {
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
      },
    );
    expect(response.status).toBe(404);
    expect(tokenProbes).toHaveLength(0);
  });

  it("answers unpaid initialize locally (no registry proxy) under overlay", async () => {
    let registryHits = 0;
    const previousFetch = globalThis.fetch;
    globalThis.fetch = (async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.includes("/registry/btc-insights")) {
        registryHits += 1;
        return new Response("should-not-forward", { status: 200 });
      }
      return previousFetch(input, init);
    }) as typeof fetch;

    try {
      const response = await SELF.fetch(
        "https://worker.test/v1/paid/mcp/btc-insights",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "Mcp-Method": "initialize",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
          }),
        },
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type") ?? "").toContain(
        "application/json",
      );
      expect(response.headers.get("mcp-session-id")).toBeNull();
      const body = (await response.json()) as {
        jsonrpc?: string;
        result?: { protocolVersion?: string };
      };
      expect(body.jsonrpc).toBe("2.0");
      expect(body.result?.protocolVersion).toBeTruthy();
      expect(registryHits).toBe(0);
      expect(tokenProbes).toHaveLength(0);
    } finally {
      globalThis.fetch = previousFetch;
    }
  });

  it("answers unpaid server/discover without an IdP mint", async () => {
    const response = await SELF.fetch(
      "https://worker.test/v1/paid/mcp/btc-insights",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          Accept: "application/json, text/event-stream",
          "Mcp-Method": "server/discover",
          "MCP-Protocol-Version": "2026-07-28",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: "discover-1",
          method: "server/discover",
          params: {
            _meta: {
              "io.modelcontextprotocol/protocolVersion": "2026-07-28",
              "io.modelcontextprotocol/clientInfo": {
                name: "CoinbaseBazaarDiscovery",
                version: "1.0",
              },
            },
          },
        }),
      },
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("PAYMENT-REQUIRED")).toBeNull();
    expect(response.headers.get("mcp-session-id")).toBeNull();
    const body = (await response.json()) as {
      result?: {
        resultType?: string;
        supportedVersions?: string[];
        capabilities?: { tools?: unknown };
        tools?: unknown;
      };
    };
    expect(body.result?.resultType).toBe("complete");
    expect(body.result?.supportedVersions).toContain("2026-07-28");
    expect(body.result?.capabilities?.tools).toEqual({});
    expect(body.result?.tools).toBeUndefined();
    expect(tokenProbes).toHaveLength(0);
  });

  it("answers the indexer handshake with or without Mcp-Session-Id", async () => {
    for (const sessionId of [undefined, "indexer-session"] as const) {
      const headers: Record<string, string> = {
        "content-type": "application/json",
        Accept: "application/json, text/event-stream",
      };
      if (sessionId) {
        headers["Mcp-Session-Id"] = sessionId;
      }
      const initialize = await SELF.fetch(
        "https://worker.test/v1/paid/mcp/btc-insights",
        {
          method: "POST",
          headers: { ...headers, "Mcp-Method": "initialize" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: {
              protocolVersion: "2025-06-18",
              capabilities: {},
              clientInfo: { name: "indexer", version: "0" },
            },
          }),
        },
      );
      expect(initialize.status, sessionId ?? "none").toBe(200);
      expect(initialize.headers.get("mcp-session-id")).toBeNull();

      const initialized = await SELF.fetch(
        "https://worker.test/v1/paid/mcp/btc-insights",
        {
          method: "POST",
          headers: {
            ...headers,
            "Mcp-Method": "notifications/initialized",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            method: "notifications/initialized",
          }),
        },
      );
      expect(initialized.status, sessionId ?? "none").toBe(202);

      const listed = await SELF.fetch(
        "https://worker.test/v1/paid/mcp/btc-insights",
        {
          method: "POST",
          headers: { ...headers, "Mcp-Method": "tools/list" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 2,
            method: "tools/list",
          }),
        },
      );
      expect(listed.status, sessionId ?? "none").toBe(200);
      const body = (await listed.json()) as {
        result?: {
          resultType?: string;
          ttlMs?: number;
          cacheScope?: string;
          tools?: unknown[];
        };
      };
      expect(body.result?.resultType).toBe("complete");
      expect(body.result?.ttlMs).toBe(3_600_000);
      expect(body.result?.cacheScope).toBe("public");
      expect((body.result?.tools ?? []).length).toBeGreaterThan(0);
    }
    expect(tokenProbes).toHaveLength(0);
  });

  it("combined Accept handshake stays local JSON; tools/call is still 402", async () => {
    let registryHits = 0;
    const previousFetch = globalThis.fetch;
    globalThis.fetch = (async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.includes("/registry/btc-insights")) {
        registryHits += 1;
        return new Response("should-not-forward", { status: 200 });
      }
      return previousFetch(input, init);
    }) as typeof fetch;

    const accept = "application/json, text/event-stream";
    try {
      for (const method of ["initialize", "tools/list", "ping"] as const) {
        const response = await SELF.fetch(
          "https://worker.test/v1/paid/mcp/btc-insights",
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              Accept: accept,
              "Mcp-Method": method,
            },
            body: JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              method,
              ...(method === "initialize"
                ? {
                    params: {
                      protocolVersion: "2025-06-18",
                      capabilities: {},
                      clientInfo: { name: "test", version: "1" },
                    },
                  }
                : {}),
            }),
          },
        );
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type") ?? "").toContain(
          "application/json",
        );
      }

      const initialized = await SELF.fetch(
        "https://worker.test/v1/paid/mcp/btc-insights",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            Accept: accept,
            "Mcp-Method": "notifications/initialized",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            method: "notifications/initialized",
          }),
        },
      );
      expect(initialized.status).toBe(202);

      const sseOnly = await SELF.fetch(
        "https://worker.test/v1/paid/mcp/btc-insights",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            Accept: "text/event-stream",
            "Mcp-Method": "initialize",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
          }),
        },
      );
      expect(sseOnly.status).toBe(406);

      const call = await SELF.fetch(
        "https://worker.test/v1/paid/mcp/btc-insights",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            Accept: accept,
            "Mcp-Method": "tools/call",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: {
              name: "get_pool_hashrate",
              arguments: { currency_type: "BTC" },
            },
          }),
        },
      );
      expect(call.status).toBe(402);
      const body = (await call.json()) as {
        session?: { call_cap?: number };
        accepts?: { description?: string };
        reason?: string;
      };
      expect(body.session).toBeUndefined();
      expect(body.accepts?.description).toContain(
        "$0.005 USDC per tool call. Each tools/call requires its own payment.",
      );
      expect(registryHits).toBe(0);
      expect(tokenProbes).toHaveLength(1);
    } finally {
      globalThis.fetch = previousFetch;
    }
  });
});
