/**
 * Gate B1-analogue for paid MCP: Base mainnet + MAINNET_OPT_IN + C3/C4 flags
 * → unpaid POST /v1/paid/mcp/btc-insights returns 402 + PAYMENT-REQUIRED on
 * eip155:8453 with session Exact $0.01 (10000 atomic) vs ping $0.001.
 * No live settle.
 */

import { SELF } from "cloudflare:test";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { resetSessionCdpServerCacheForTests } from "../src/cdp-session-gate";
import { paidMcpChallengeResourceDescription } from "../src/discovery";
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
      jsonrpc?: string;
      id?: number;
      error?: unknown;
      accepts?: unknown;
      result?: {
        structuredContent?: unknown;
        isError?: boolean;
        content?: Array<{ type?: string; text?: string }>;
      };
    };
    expect(body.jsonrpc).toBe("2.0");
    expect(body.id).toBe(1);
    expect(body).not.toHaveProperty("error");
    expect(body).not.toHaveProperty("accepts");
    expect(body).not.toHaveProperty("resource");
    expect(body).not.toHaveProperty("extensions");
    expect(body).not.toHaveProperty("session");
    expect(body.result?.isError).toBe(true);
    expect(body.result?.structuredContent).toEqual(decoded);
    expect(body.result?.content?.[0]?.text).toBe(JSON.stringify(decoded));
    const resource = decoded.resource as { description?: string; url?: string };
    expect(resource.url).toBe(
      "https://worker.test/v1/paid/mcp/btc-insights?tool=get_network_overview",
    );
    expect(String(resource.description)).toBe(
      paidMcpChallengeResourceDescription("get_network_overview"),
    );
    expect(String(resource.description).startsWith("Use when")).toBe(false);
  });
});
