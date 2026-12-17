/**
 * X402_MCP_EVENT_STREAM_CHALLENGE_200=true: unpaid tools/call whose Accept
 * includes text/event-stream returns HTTP 200 with the same payment tool
 * result and PAYMENT-REQUIRED header. Payment attempts stay on 402.
 * No live settle. Per-call price stays Exact $0.005 (5000 atomic).
 */

import { SELF } from "cloudflare:test";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { resetSessionCdpServerCacheForTests } from "../src/cdp-session-gate";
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

describe("event-stream unpaid tools/call challenge on HTTP 200", () => {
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
          access_token: "test-kc-access-token-event-stream-200",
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

  async function postToolsCall(
    accept: string,
    extraHeaders: Record<string, string> = {},
  ): Promise<Response> {
    return SELF.fetch("https://worker.test/v1/paid/mcp/btc-insights", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        Accept: accept,
        "Mcp-Method": "tools/call",
        ...extraHeaders,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "get_network_overview", arguments: {} },
      }),
    });
  }

  async function expectToolResult(response: Response, status: number) {
    expect(response.status).toBe(status);
    const paymentRequired =
      response.headers.get("PAYMENT-REQUIRED") ||
      response.headers.get("payment-required");
    const decoded = decodePaymentRequired(paymentRequired);
    const accepts = decoded.accepts as Array<Record<string, unknown>>;
    expect(accepts[0]?.scheme).toBe("exact");
    expect(accepts[0]?.network).toBe("eip155:8453");
    expect(accepts[0]?.amount).toBe("5000");
    const body = (await response.json()) as {
      jsonrpc?: string;
      id?: number;
      result?: {
        isError?: boolean;
        structuredContent?: unknown;
        content?: Array<{ text?: string }>;
      };
    };
    expect(body.jsonrpc).toBe("2.0");
    expect(body.id).toBe(4);
    expect(body.result?.isError).toBe(true);
    expect(body.result?.structuredContent).toEqual(decoded);
    expect(body.result?.content?.[0]?.text).toBe(JSON.stringify(decoded));
    expect(settleCalls).toBe(0);
  }

  it("returns HTTP 200 when Accept includes text/event-stream", async () => {
    const response = await postToolsCall("application/json, text/event-stream");
    await expectToolResult(response, 200);
  });

  it("returns HTTP 200 for event-stream alone", async () => {
    const response = await postToolsCall("text/event-stream");
    await expectToolResult(response, 200);
  });

  it("keeps HTTP 402 when Accept is JSON only", async () => {
    const response = await postToolsCall("application/json");
    await expectToolResult(response, 402);
  });

  it("keeps HTTP 402 when text/event-stream is offered at q=0", async () => {
    const response = await postToolsCall(
      "application/json, text/event-stream;q=0",
    );
    await expectToolResult(response, 402);
  });

  it("keeps HTTP 402 when X-PAYMENT is present", async () => {
    const response = await postToolsCall(
      "application/json, text/event-stream",
      {
        "X-PAYMENT": "legacy-payment-attempt",
      },
    );
    await expectToolResult(response, 402);
  });

  it("keeps HTTP 402 when PAYMENT-SIGNATURE is present", async () => {
    const response = await postToolsCall(
      "application/json, text/event-stream",
      {
        "PAYMENT-SIGNATURE": "not-a-payment",
        "X-X402-MCP-Result": "200",
      },
    );
    expect(response.status).toBe(402);
    const body = (await response.json()) as { error?: string };
    expect(body.error).toBe("payment_required");
    expect(settleCalls).toBe(0);
  });
});
