/**
 * Gate B1-analogue for paid MCP: Base mainnet + MAINNET_OPT_IN + C3/C4 flags
 * → unpaid POST /v1/paid/mcp/btc-insights returns 402 + PAYMENT-REQUIRED on
 * eip155:8453 with session Exact $0.01 (10000 atomic) vs ping $0.001.
 * No live settle.
 */

import { SELF } from "cloudflare:test";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { resetSessionCdpServerCacheForTests } from "../src/cdp-session-gate";
import { MAINNET_PAID_MCP_SESSION_PRICE } from "../src/env";
import { resetKeycloakClientCacheForTests } from "../src/index";

const TOKEN_URL =
  "http://keycloak.localhost:9/realms/mcp-gateway/protocol/openid-connect/token";

const CDP_SUPPORTED = {
  kinds: [
    {
      x402Version: 2,
      scheme: "exact",
      network: "eip155:8453",
    },
  ],
  extensions: [] as string[],
  signers: {} as Record<string, string[]>,
};

function decodePaymentRequired(header: string | null): Record<string, unknown> {
  expect(header).toBeTruthy();
  const json = atob(header as string);
  return JSON.parse(json) as Record<string, unknown>;
}

describe("x402 gateway Worker (mainnet paid MCP armed, unpaid 402)", () => {
  const originalFetch = globalThis.fetch;
  let settleCalls = 0;

  beforeAll(() => {
    globalThis.fetch = (async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> => {
      const url = String(input instanceof Request ? input.url : input);

      if (
        url === TOKEN_URL ||
        url.startsWith("http://keycloak.localhost:9/realms/")
      ) {
        return Response.json({
          access_token: "test-kc-access-token-mainnet-mcp",
          expires_in: 300,
          token_type: "Bearer",
        });
      }

      if (url.includes("/platform/v2/x402/supported")) {
        return Response.json(CDP_SUPPORTED);
      }
      if (
        url.includes("/platform/v2/x402/verify") ||
        url.includes("/platform/v2/x402/settle")
      ) {
        settleCalls += 1;
        return new Response("unexpected facilitator call on unpaid request", {
          status: 500,
        });
      }

      return originalFetch(input, init);
    }) as typeof fetch;
  });

  beforeEach(() => {
    settleCalls = 0;
    resetKeycloakClientCacheForTests();
    resetSessionCdpServerCacheForTests();
  });

  afterAll(() => {
    globalThis.fetch = originalFetch;
    resetKeycloakClientCacheForTests();
    resetSessionCdpServerCacheForTests();
  });

  it("returns unpaid 402 + PAYMENT-REQUIRED for POST /v1/paid/mcp/btc-insights on eip155:8453", async () => {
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

    expect(response.status).toBe(402);
    expect(response.headers.get("X-Request-ID")).toBeTruthy();
    expect(settleCalls).toBe(0);

    const paymentRequired =
      response.headers.get("PAYMENT-REQUIRED") ||
      response.headers.get("payment-required");
    const decoded = decodePaymentRequired(paymentRequired);
    expect(
      decoded.x402Version === 2 || decoded.x402Version === "2",
    ).toBeTruthy();
    expect(JSON.stringify(decoded)).toContain("eip155:8453");
    expect(MAINNET_PAID_MCP_SESSION_PRICE).toBe("$0.01");
    const accepts = decoded.accepts as Array<Record<string, unknown>>;
    expect(accepts.length).toBeGreaterThan(0);
    const accepted = accepts[0]!;
    expect(accepted.scheme).toBe("exact");
    expect(accepted.network).toBe("eip155:8453");
    expect(accepted.amount).toBe("10000");
    expect(accepted.maxTimeoutSeconds).toBe(300);
    expect(String(accepted.asset).toLowerCase()).toBe(
      "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
    );

    const body = (await response.json()) as {
      error?: string;
      accepts?: {
        network?: string;
        price?: string;
        resource?: string;
        description?: string;
      };
    };
    expect(body.error).toBe("payment_required");
    expect(body.accepts?.network).toBe("eip155:8453");
    expect(body.accepts?.price).toBe(MAINNET_PAID_MCP_SESSION_PRICE);
    expect(body.accepts?.resource).toBe("/v1/paid/mcp/btc-insights");
    expect(body.accepts?.description ?? "").toContain("10 tool calls");
  });

  it("combined Accept handshake stays local and returns JSON", async () => {
    let registryHits = 0;
    let tokenHits = 0;
    const previous = globalThis.fetch;
    globalThis.fetch = (async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.includes("127.0.0.1:9") || url.includes("/registry/")) {
        registryHits += 1;
      }
      if (url.includes("keycloak") || url.includes("/token")) {
        tokenHits += 1;
      }
      return previous(input, init);
    }) as typeof fetch;

    try {
      for (const method of ["initialize", "tools/list", "ping"] as const) {
        const response = await SELF.fetch(
          "https://worker.test/v1/paid/mcp/btc-insights",
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              Accept: "application/json, text/event-stream",
              "Mcp-Method": method,
            },
            body: JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              method,
              params:
                method === "initialize"
                  ? { protocolVersion: "2025-06-18" }
                  : {},
            }),
          },
        );
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type") ?? "").toContain(
          "application/json",
        );
        expect(response.headers.get("mcp-session-id")).toBeNull();
      }

      const initialized = await SELF.fetch(
        "https://worker.test/v1/paid/mcp/btc-insights",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            Accept: "application/json, text/event-stream",
            "Mcp-Method": "notifications/initialized",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            method: "notifications/initialized",
          }),
        },
      );
      expect(initialized.status).toBe(202);
      expect(await initialized.text()).toBe("");

      const streamOnly = await SELF.fetch(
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
            params: {},
          }),
        },
      );
      expect(streamOnly.status).toBe(406);
      expect(registryHits).toBe(0);
      expect(tokenHits).toBe(0);
      expect(settleCalls).toBe(0);
    } finally {
      globalThis.fetch = previous;
    }
  });

  it("combined Accept on unpaid tools/call returns 402 with PAYMENT-REQUIRED", async () => {
    const response = await SELF.fetch(
      "https://worker.test/v1/paid/mcp/btc-insights",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          Accept: "application/json, text/event-stream",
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
    expect(response.status).toBe(402);
    const paymentRequired =
      response.headers.get("PAYMENT-REQUIRED") ||
      response.headers.get("payment-required");
    expect(paymentRequired).toBeTruthy();
    const decoded = decodePaymentRequired(paymentRequired);
    expect(JSON.stringify(decoded)).toContain("10 tool calls");
    const accepts = decoded.accepts as Array<Record<string, unknown>>;
    expect(accepts[0]?.amount).toBe("10000");
    const body = (await response.json()) as {
      accepts?: { description?: string };
      session?: { call_cap?: number };
    };
    expect(body.session?.call_cap).toBe(10);
    expect(body.accepts?.description ?? "").toContain("10 tool calls");
    expect(settleCalls).toBe(0);
  });
});
