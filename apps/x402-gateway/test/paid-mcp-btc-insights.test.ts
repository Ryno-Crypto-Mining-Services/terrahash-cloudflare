/**
 * Worker-level SELF.fetch coverage for staging btc-insights opt-in wiring.
 * Unit tests already cover overlay helpers; this proves index.ts applies the
 * flag + Sepolia/CDP allowlist and challenge-only gate end-to-end.
 */

import { SELF } from "cloudflare:test";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { resetKeycloakClientCacheForTests } from "../src/index";

const TOKEN_URL =
  "http://127.0.0.1:9/realms/mcp-gateway/protocol/openid-connect/token";

describe("x402 gateway Worker (staging paid MCP btc-insights)", () => {
  const originalFetch = globalThis.fetch;

  beforeAll(() => {
    globalThis.fetch = (async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> => {
      const url = String(input instanceof Request ? input.url : input);
      if (url === TOKEN_URL || url.startsWith("http://127.0.0.1:9/")) {
        if (url.includes("/token") || url === TOKEN_URL) {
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
    resetKeycloakClientCacheForTests();
  });

  afterAll(() => {
    globalThis.fetch = originalFetch;
    resetKeycloakClientCacheForTests();
  });

  it("POST /v1/paid/mcp/btc-insights returns 402 after IdP mint (challenge-only)", async () => {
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
        }),
      },
    );

    expect(response.status).toBe(402);
    const body = (await response.json()) as {
      error?: string;
      accepts?: { price?: string; network?: string; resource?: string };
    };
    expect(body.error).toBe("payment_required");
    expect(body.accepts?.resource).toBe("/v1/paid/mcp/btc-insights");
    expect(body.accepts?.network).toBe("eip155:84532");
    expect(body.accepts?.price).toBe("$0.01");
    expect(response.headers.get("X-Request-ID")).toBeTruthy();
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
        }),
      },
    );
    expect(response.status).toBe(404);
  });

  it("keeps free MCP methods closed (no registry proxy) under overlay", async () => {
    let registryHits = 0;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.includes("/registry/btc-insights")) {
        registryHits += 1;
        return new Response("should-not-forward", { status: 200 });
      }
      return originalFetch(input, init);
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
      expect(response.status).toBe(404);
      expect(registryHits).toBe(0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
