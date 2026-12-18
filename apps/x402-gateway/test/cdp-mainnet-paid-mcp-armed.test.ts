/**
 * Gate B1-analogue for paid MCP: Base mainnet + MAINNET_OPT_IN + C3/C4 flags
 * → unpaid POST /v1/paid/mcp/btc-insights returns 402 + PAYMENT-REQUIRED on
 * eip155:8453 with per-call Exact $0.005 (5000 atomic) vs ping $0.001.
 * No live settle.
 */

import { SELF } from "cloudflare:test";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { resetSessionCdpServerCacheForTests } from "../src/cdp-session-gate";
import { paidMcpBareHttpServerDescription } from "../src/discovery";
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
    expect(MAINNET_PAID_MCP_SESSION_PRICE).toBe("$0.005");
    const accepts = decoded.accepts as Array<Record<string, unknown>>;
    expect(accepts.length).toBeGreaterThan(0);
    const accepted = accepts[0]!;
    expect(accepted.scheme).toBe("exact");
    expect(accepted.network).toBe("eip155:8453");
    expect(accepted.amount).toBe("5000");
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
    expect(resource.url).toBe("https://worker.test/v1/paid/mcp/btc-insights");
    expect(
      (
        decoded.extensions as {
          bazaar?: { info?: { input?: { type?: string } } };
        }
      )?.bazaar?.info?.input?.type,
    ).toBe("http");
    expect(String(resource.description)).toBe(
      paidMcpBareHttpServerDescription(),
    );
    expect(String(resource.description).startsWith("Use when")).toBe(false);
  });

  const toolsCallBody = JSON.stringify({
    jsonrpc: "2.0",
    id: 7,
    method: "tools/call",
    params: { name: "get_network_overview", arguments: {} },
  });

  async function postToolsCall(
    url: string,
    headers: Record<string, string> = {},
  ): Promise<Response> {
    return SELF.fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        Accept: "application/json, text/event-stream",
        "Mcp-Method": "tools/call",
        ...headers,
      },
      body: toolsCallBody,
    });
  }

  const bareResourceUrl = "https://worker.test/v1/paid/mcp/btc-insights";
  const overviewToolUrl =
    "https://worker.test/v1/paid/mcp/btc-insights?tool=get_network_overview";

  async function expectPaymentToolResult(
    response: Response,
    status: number,
    resourceUrl: string = bareResourceUrl,
  ): Promise<void> {
    expect(response.status).toBe(status);
    expect(response.headers.get("content-type") ?? "").toContain(
      "application/json",
    );
    const paymentRequired =
      response.headers.get("PAYMENT-REQUIRED") ||
      response.headers.get("payment-required");
    const decoded = decodePaymentRequired(paymentRequired);
    const accepts = decoded.accepts as Array<Record<string, unknown>>;
    expect(accepts[0]?.amount).toBe("5000");
    expect(accepts[0]?.network).toBe("eip155:8453");
    const body = (await response.json()) as {
      jsonrpc?: string;
      id?: number;
      error?: unknown;
      result?: {
        isError?: boolean;
        structuredContent?: unknown;
        content?: Array<{ type?: string; text?: string }>;
      };
    };
    expect(body.jsonrpc).toBe("2.0");
    expect(body.id).toBe(7);
    expect(body).not.toHaveProperty("error");
    expect(body.result?.isError).toBe(true);
    expect(body.result?.structuredContent).toEqual(decoded);
    expect(body.result?.content?.[0]?.text).toBe(JSON.stringify(decoded));
    const resource = decoded.resource as { url?: string };
    expect(resource.url).toBe(resourceUrl);
    expect(resource.url).not.toContain("challenge=");
    const input = (
      decoded.extensions as {
        bazaar?: { info?: { input?: { type?: string; toolName?: string } } };
      }
    )?.bazaar?.info?.input;
    if (resourceUrl.includes("?tool=")) {
      expect(input?.type).toBe("mcp");
      expect(input?.toolName).toBe("get_network_overview");
    } else {
      expect(input?.type).toBe("http");
    }
  }

  it("returns HTTP 200 for the same tool result when X-X402-MCP-Result is 200", async () => {
    const response = await postToolsCall(
      "https://worker.test/v1/paid/mcp/btc-insights",
      { "X-X402-MCP-Result": "200" },
    );
    await expectPaymentToolResult(response, 200);
    expect(settleCalls).toBe(0);
  });

  it("returns HTTP 200 for the same tool result when challenge=mcp", async () => {
    const alone = await postToolsCall(
      "https://worker.test/v1/paid/mcp/btc-insights?challenge=mcp",
    );
    await expectPaymentToolResult(alone, 200);
    const besideTool = await postToolsCall(
      "https://worker.test/v1/paid/mcp/btc-insights?tool=get_network_overview&challenge=mcp",
    );
    await expectPaymentToolResult(besideTool, 200, overviewToolUrl);
    const challengeFirst = await postToolsCall(
      "https://worker.test/v1/paid/mcp/btc-insights?challenge=mcp&tool=get_network_overview",
    );
    await expectPaymentToolResult(challengeFirst, 200, overviewToolUrl);
  });

  it("rejects a tool query that adds a parameter other than challenge=mcp", async () => {
    const response = await postToolsCall(
      "https://worker.test/v1/paid/mcp/btc-insights?tool=get_network_overview&extra=1",
    );
    expect(response.status).toBe(400);
  });

  it("keeps HTTP 402 when the opt-in header is not exactly 200", async () => {
    const response = await postToolsCall(
      "https://worker.test/v1/paid/mcp/btc-insights",
      { "X-X402-MCP-Result": "402" },
    );
    await expectPaymentToolResult(response, 402);
  });

  it("keeps HTTP 402 when challenge is not mcp", async () => {
    const response = await postToolsCall(
      "https://worker.test/v1/paid/mcp/btc-insights?challenge=MCP",
    );
    await expectPaymentToolResult(response, 402);
  });

  it("keeps HTTP 402 when a legacy X-PAYMENT header is present with the opt-in", async () => {
    const response = await postToolsCall(
      "https://worker.test/v1/paid/mcp/btc-insights?challenge=mcp",
      {
        "X-X402-MCP-Result": "200",
        "X-PAYMENT": "legacy-payment-attempt",
      },
    );
    await expectPaymentToolResult(response, 402);
    expect(settleCalls).toBe(0);
  });

  it("keeps HTTP 402 when PAYMENT-SIGNATURE is present with the opt-in", async () => {
    const response = await postToolsCall(
      "https://worker.test/v1/paid/mcp/btc-insights",
      {
        "X-X402-MCP-Result": "200",
        "PAYMENT-SIGNATURE": "not-a-payment",
      },
    );
    expect(response.status).toBe(402);
    const body = (await response.json()) as {
      error?: string;
      result?: { isError?: boolean };
    };
    expect(body.result?.isError).not.toBe(true);
    expect(body.error).toBe("payment_required");
  });

  it("keeps empty POST and GET on HTTP 402 when challenge=mcp", async () => {
    const emptyPost = await SELF.fetch(
      "https://worker.test/v1/paid/mcp/btc-insights?challenge=mcp",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "X-X402-MCP-Result": "200",
        },
        body: "",
      },
    );
    expect(emptyPost.status).toBe(402);
    const emptyBody = (await emptyPost.json()) as { error?: string };
    expect(emptyBody.error).toBe("payment_required");

    const getChallenge = await SELF.fetch(
      "https://worker.test/v1/paid/mcp/btc-insights?challenge=mcp",
      {
        method: "GET",
        headers: { "X-X402-MCP-Result": "200" },
      },
    );
    expect(getChallenge.status).toBe(402);
    const getBody = (await getChallenge.json()) as { error?: string };
    expect(getBody.error).toBe("payment_required");
  });

  it("leaves tools/list free when the HTTP 200 challenge opt-in is set", async () => {
    const listed = await SELF.fetch(
      "https://worker.test/v1/paid/mcp/btc-insights?challenge=mcp",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          Accept: "application/json, text/event-stream",
          "Mcp-Method": "tools/list",
          "X-X402-MCP-Result": "200",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/list",
        }),
      },
    );
    expect(listed.status).toBe(200);
    expect(listed.headers.get("PAYMENT-REQUIRED")).toBeNull();
    const body = (await listed.json()) as {
      result?: { tools?: unknown[] };
    };
    expect((body.result?.tools ?? []).length).toBeGreaterThan(0);
  });

  it("keeps stock event-stream Accept on HTTP 402 while the env flag is off", async () => {
    const response = await postToolsCall(
      "https://worker.test/v1/paid/mcp/btc-insights",
      { Accept: "text/event-stream" },
    );
    await expectPaymentToolResult(response, 402);
  });

  it("GET /.well-known/x402 matches live 402 amount/network/asset/payTo", async () => {
    const challenge = await postToolsCall(
      "https://worker.test/v1/paid/mcp/btc-insights",
    );
    expect(challenge.status).toBe(402);
    const paymentRequired =
      challenge.headers.get("PAYMENT-REQUIRED") ||
      challenge.headers.get("payment-required");
    const decoded = decodePaymentRequired(paymentRequired);
    const live = (decoded.accepts as Array<Record<string, unknown>>)[0]!;

    const published = await SELF.fetch("https://worker.test/.well-known/x402");
    expect(published.status).toBe(200);
    expect(published.headers.get("Content-Type")).toBe(
      "application/json; charset=utf-8",
    );
    expect(published.headers.get("Access-Control-Allow-Origin")).toBeNull();
    const body = (await published.json()) as {
      resources: Array<{
        url: string;
        method: string;
        accepts: Array<Record<string, unknown>>;
      }>;
      ownershipProofs?: string[];
    };
    expect(body).not.toHaveProperty("ownershipProofs");
    const mcpResources = body.resources.filter(
      (r) => r.url === "https://worker.test/v1/paid/mcp/btc-insights",
    );
    expect(mcpResources.map((r) => r.method).sort()).toEqual(["GET", "POST"]);
    for (const mcp of mcpResources) {
      const accepts = mcp.accepts[0];
      expect(accepts?.scheme).toBe("exact");
      expect(accepts?.network).toBe(live.network);
      expect(accepts?.amount).toBe(live.amount);
      expect(accepts?.maxAmountRequired).toBe(live.amount);
      expect(String(accepts?.asset).toLowerCase()).toBe(
        String(live.asset).toLowerCase(),
      );
      expect(String(accepts?.payTo).toLowerCase()).toBe(
        String(live.payTo).toLowerCase(),
      );
    }
  });

  it("GET /openapi.json publishes fixed USD x-payment-info.price on GET and POST", async () => {
    const response = await SELF.fetch("https://worker.test/openapi.json");
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      openapi: string;
      servers: Array<{ url: string }>;
      paths: Record<
        string,
        {
          get?: {
            "x-payment-info"?: {
              price?: { mode?: string; amount?: string; currency?: string };
            };
          };
          post?: {
            "x-payment-info"?: {
              price?: { mode?: string; amount?: string; currency?: string };
            };
          };
        }
      >;
    };
    expect(body.openapi).toBe("3.1.0");
    expect(body.servers[0]?.url).toBe("https://worker.test");
    const expectedPrice = {
      mode: "fixed",
      amount: "0.005",
      currency: "USD",
    };
    expect(
      body.paths["/v1/paid/mcp/btc-insights"]?.get?.["x-payment-info"]?.price,
    ).toEqual(expectedPrice);
    expect(
      body.paths["/v1/paid/mcp/btc-insights"]?.post?.["x-payment-info"]?.price,
    ).toEqual(expectedPrice);
  });
});
