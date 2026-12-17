/**
 * Worker-runtime SELF.fetch coverage for founder-armed CDP session settle
 * (Gate 2). Mocks CDP facilitator + Keycloak + registry; no live settle.
 */

import { SELF } from "cloudflare:test";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  decodePaymentRequiredHeader,
  decodePaymentResponseHeader,
  encodePaymentSignatureHeader,
} from "@x402/core/http";
import { BTC_INSIGHTS_TOOLS } from "../src/btc-insights-tools";
import { resetSessionCdpServerCacheForTests } from "../src/cdp-session-gate";
import { FACILITATOR_RESOURCE_DESCRIPTION_MAX_CHARS } from "../src/cdp-facilitator-payload";
import {
  PAID_MCP_PER_CALL_PRICE_SENTENCE,
  paidMcpBareHttpServerDescription,
  paidMcpBazaarCatalogDescription,
} from "../src/discovery";
import { resetKeycloakClientCacheForTests } from "../src/index";
import { validateBtcInsightsArguments } from "../src/tool-arguments";
import { SESSION_TOKEN_HEADER } from "../src/upstream/headers";

// TA-345 L2: IdP host (*.localhost allowlisted) ≠ registry loopback.
const TOKEN_URL =
  "http://keycloak.localhost:9/realms/mcp-gateway/protocol/openid-connect/token";
const REGISTRY_PREFIX = "http://127.0.0.1:9/registry/btc-insights";
const INTAKE_URL =
  "https://origin.api.rynocrypto.com/v1/entitlement/cdp-settle";
const TX = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const PAYER = "0x0000000000000000000000000000000000000001";

const CDP_SUPPORTED = {
  kinds: [
    {
      x402Version: 2,
      scheme: "exact",
      network: "eip155:84532",
    },
  ],
  extensions: [] as string[],
  signers: {} as Record<string, string[]>,
};

describe("x402 gateway Worker (armed paid MCP session settle)", () => {
  const originalFetch = globalThis.fetch;
  let settleCalls = 0;
  let verifyCalls = 0;
  let facilitatorBodies: Array<{
    url: string;
    body: {
      paymentPayload?: {
        resource?: { url?: string; description?: string };
        extensions?: { bazaar?: { info?: { input?: { type?: string } } } };
      };
    };
  }> = [];
  let intakePosts = 0;
  let registryHits = 0;
  /** Ordered outbound hops seen by workerd/Miniflare global fetch mock. */
  let hopLog: string[] = [];

  beforeAll(() => {
    globalThis.fetch = (async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> => {
      const url = String(input instanceof Request ? input.url : input);
      const headers = new Headers(init?.headers);

      if (
        url === TOKEN_URL ||
        url.startsWith("http://keycloak.localhost:9/realms/")
      ) {
        // Workers ignore Connection; assert we do not pretend otherwise.
        expect(headers.get("connection")).toBeNull();
        hopLog.push("keycloak-token");
        return Response.json({
          access_token: `test-kc-access-token-${hopLog.filter((h) => h === "keycloak-token").length}`,
          expires_in: 300,
          token_type: "Bearer",
        });
      }

      if (url.includes("/platform/v2/x402/supported")) {
        hopLog.push("cdp-supported");
        return Response.json(CDP_SUPPORTED);
      }
      if (url.includes("/platform/v2/x402/verify")) {
        verifyCalls += 1;
        hopLog.push("cdp-verify");
        if (typeof init?.body === "string") {
          facilitatorBodies.push({
            url,
            body: JSON.parse(init.body) as {
              paymentPayload?: {
                resource?: { url?: string };
                extensions?: {
                  bazaar?: { info?: { input?: { type?: string } } };
                };
              };
            },
          });
        }
        return Response.json({ isValid: true, payer: PAYER });
      }
      if (url.includes("/platform/v2/x402/settle")) {
        settleCalls += 1;
        hopLog.push("cdp-settle");
        if (typeof init?.body === "string") {
          facilitatorBodies.push({
            url,
            body: JSON.parse(init.body) as {
              paymentPayload?: {
                resource?: { url?: string };
                extensions?: {
                  bazaar?: { info?: { input?: { type?: string } } };
                };
              };
            },
          });
        }
        return new Response(
          JSON.stringify({
            success: true,
            transaction: TX,
            network: "eip155:84532",
            payer: PAYER,
            amount: "5000",
          }),
          {
            status: 200,
            headers: {
              "content-type": "application/json",
              "EXTENSION-RESPONSES": btoa(
                JSON.stringify({
                  bazaar: {
                    status: "processing",
                    apiKeySecret: "do-not-log",
                  },
                }),
              ),
            },
          },
        );
      }

      if (
        url.startsWith(REGISTRY_PREFIX) ||
        url.includes("/registry/btc-insights")
      ) {
        registryHits += 1;
        expect(headers.get("connection")).toBeNull();
        const mcpMethod = headers.get("Mcp-Method") ?? "";
        const httpMethod = (init?.method ?? "POST").toUpperCase();
        if (httpMethod === "DELETE") {
          hopLog.push("registry-delete");
          return new Response(null, { status: 200 });
        }
        if (mcpMethod === "initialize") {
          hopLog.push("registry-initialize");
          return Response.json(
            { jsonrpc: "2.0", id: "x402-mcp-init", result: { ok: true } },
            {
              status: 200,
              headers: { "mcp-session-id": "test-mcp-session" },
            },
          );
        }
        if (mcpMethod === "notifications/initialized") {
          hopLog.push("registry-initialized");
          return new Response(null, { status: 202 });
        }
        hopLog.push("registry-tools-call");
        return Response.json(
          { jsonrpc: "2.0", id: 1, result: { ok: true } },
          {
            status: 200,
            headers: {
              // Origin must not be able to forge settle proof (AppSec #93).
              "PAYMENT-RESPONSE": "forged-registry-settle",
              "X-PAYMENT-RESPONSE": "forged-registry-settle-v1",
            },
          },
        );
      }

      if (url === INTAKE_URL) {
        intakePosts += 1;
        hopLog.push("entitlement-intake");
        return Response.json({
          kind: "granted",
          payment_id: `cdp:eip155:84532:settle:tx:${TX}`,
          entitlement_id: "ent-runtime-1",
          reused: false,
        });
      }

      return originalFetch(input, init);
    }) as typeof fetch;
  });

  beforeEach(() => {
    settleCalls = 0;
    verifyCalls = 0;
    facilitatorBodies = [];
    intakePosts = 0;
    registryHits = 0;
    hopLog = [];
    resetKeycloakClientCacheForTests();
    resetSessionCdpServerCacheForTests();
  });

  afterAll(() => {
    globalThis.fetch = originalFetch;
    resetKeycloakClientCacheForTests();
    resetSessionCdpServerCacheForTests();
  });

  it("unpaid tools/call still 402 with PAYMENT-REQUIRED when settle armed", async () => {
    const exampleTool = BTC_INSIGHTS_TOOLS.find(
      (tool) => tool.name === "get_pool_hashrate",
    );
    expect(exampleTool).toBeTruthy();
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
    const decoded = decodePaymentRequiredHeader(paymentRequired!);
    const extensions = decoded.extensions as
      | {
          bazaar?: {
            info?: {
              input?: {
                type?: string;
                toolName?: string;
                transport?: string;
                inputSchema?: { type?: string };
                example?: unknown;
              };
            };
            schema?: unknown;
          };
        }
      | undefined;
    expect(extensions?.bazaar?.info).toBeTruthy();
    expect(extensions?.bazaar?.schema).toBeTruthy();
    const httpInput = extensions?.bazaar?.info?.input as {
      type?: string;
      method?: string;
      bodyType?: string;
      body?: {
        method?: string;
        params?: { name?: string; arguments?: { currency_type?: string } };
      };
    };
    expect(httpInput?.type).toBe("http");
    expect(httpInput?.method).toBe("POST");
    expect(httpInput?.bodyType).toBe("json");
    expect(httpInput?.body?.method).toBe("tools/call");
    expect(httpInput?.body?.params?.name).toBe("get_pool_hashrate");
    expect(httpInput?.body?.params?.arguments).toEqual({
      currency_type: "BTC",
    });
    expect(httpInput?.body).not.toEqual({ currency_type: "BTC" });
    expect(decoded.resource).toMatchObject({
      url: "https://worker.test/v1/paid/mcp/btc-insights",
      mimeType: "application/json",
    });
    expect(decoded.resource).not.toHaveProperty("iconUrl");
    const accepts = decoded.accepts as Array<Record<string, unknown>>;
    expect(accepts.length).toBeGreaterThan(0);
    const accepted = accepts[0]!;
    expect(accepted.scheme).toBe("exact");
    expect(accepted.network).toBe("eip155:84532");
    expect(accepted.maxTimeoutSeconds).toBe(300);
    expect(accepted.amount).toBe("5000");
    expect(typeof accepted.payTo).toBe("string");
    expect(typeof accepted.asset).toBe("string");
    expect(
      String((decoded.resource as { description?: string }).description),
    ).toBe(paidMcpBareHttpServerDescription());
    expect(
      String(
        (decoded.resource as { description?: string }).description,
      ).startsWith("Use when"),
    ).toBe(false);
    const body = (await response.json()) as {
      jsonrpc?: string;
      id?: number;
      error?: unknown;
      result?: {
        isError?: boolean;
        structuredContent?: unknown;
        content?: Array<{ text?: string }>;
      };
    };
    expect(body.jsonrpc).toBe("2.0");
    expect(body.id).toBe(1);
    expect(body).not.toHaveProperty("error");
    expect(body).not.toHaveProperty("accepts");
    expect(body).not.toHaveProperty("session");
    expect(body.result?.isError).toBe(true);
    expect(body.result?.structuredContent).toEqual(decoded);
    expect(body.result?.content?.[0]?.text).toBe(JSON.stringify(decoded));
    expect(
      String((decoded.resource as { description?: string }).description),
    ).toBe(paidMcpBareHttpServerDescription());
    expect(settleCalls).toBe(0);
    expect(registryHits).toBe(0);
  });

  it("unpaid empty POST still 402 with PAYMENT-REQUIRED when settle armed", async () => {
    const response = await SELF.fetch(
      "https://worker.test/v1/paid/mcp/btc-insights",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "",
      },
    );
    expect(response.status).toBe(402);
    const paymentRequired =
      response.headers.get("PAYMENT-REQUIRED") ||
      response.headers.get("payment-required");
    expect(paymentRequired).toBeTruthy();
    const decoded = decodePaymentRequiredHeader(paymentRequired!);
    const extensions = decoded.extensions as
      | {
          bazaar?: {
            info?: { input?: { toolName?: string } };
            schema?: unknown;
          };
        }
      | undefined;
    expect(extensions?.bazaar?.info).toBeTruthy();
    expect(extensions?.bazaar?.schema).toBeTruthy();
    const httpInput = extensions?.bazaar?.info?.input as {
      type?: string;
      body?: { method?: string; params?: { name?: string } };
    };
    expect(httpInput?.type).toBe("http");
    expect(httpInput?.body?.method).toBe("tools/call");
    expect(httpInput?.body?.params?.name).toBe("get_pool_hashrate");
    expect((decoded.resource as { url?: string }).url).toBe(
      "https://worker.test/v1/paid/mcp/btc-insights",
    );
    const body = (await response.json()) as { error?: string };
    expect(body.error).toBe("payment_required");
    expect(settleCalls).toBe(0);
    expect(verifyCalls).toBe(0);
    expect(registryHits).toBe(0);
  });

  it("unpaid tools/call without params.name challenges 402", async () => {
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
    const paymentRequired =
      response.headers.get("PAYMENT-REQUIRED") ||
      response.headers.get("payment-required");
    expect(paymentRequired).toBeTruthy();
    const decoded = decodePaymentRequiredHeader(paymentRequired!);
    expect((decoded.resource as { url?: string }).url).toBe(
      "https://worker.test/v1/paid/mcp/btc-insights",
    );
    const body = (await response.json()) as {
      jsonrpc?: string;
      id?: number;
      result?: {
        isError?: boolean;
        structuredContent?: { resource?: { url?: string } };
      };
    };
    expect(body).not.toHaveProperty("error");
    expect(body.jsonrpc).toBe("2.0");
    expect(body.id).toBe(1);
    expect(body.result?.isError).toBe(true);
    expect(body.result?.structuredContent?.resource?.url).toBe(
      "https://worker.test/v1/paid/mcp/btc-insights",
    );
    expect(settleCalls).toBe(0);
    expect(verifyCalls).toBe(0);
    expect(registryHits).toBe(0);
  });

  it("keeps a paid tools/call without params.name at 400", async () => {
    const challenge = await SELF.fetch(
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
    expect(challenge.status).toBe(402);
    const paymentRequiredHeader =
      challenge.headers.get("PAYMENT-REQUIRED") ||
      challenge.headers.get("payment-required");
    const decoded = decodePaymentRequiredHeader(paymentRequiredHeader!);
    const accepts = decoded.accepts as Array<Record<string, unknown>>;
    const accepted = accepts[0]!;
    const paymentPayload = {
      x402Version: 2,
      resource: decoded.resource,
      accepted,
      payload: {
        signature: "0x",
        authorization: {
          from: PAYER,
          to: accepted.payTo,
          value: accepted.amount,
          validAfter: "0",
          validBefore: "9999999999",
          nonce: "0xmissing-name",
        },
      },
    };
    const response = await SELF.fetch(
      "https://worker.test/v1/paid/mcp/btc-insights",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          "PAYMENT-SIGNATURE": encodePaymentSignatureHeader(
            paymentPayload as never,
          ),
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
        }),
      },
    );
    expect(response.status).toBe(400);
    const body = (await response.json()) as { error?: string };
    expect(body.error).toMatch(/tools_call_missing_/);
    expect(settleCalls).toBe(0);
  });

  it("returns 402 for a tools/call whose arguments are null", async () => {
    const response = await SELF.fetch(
      "https://worker.test/v1/paid/mcp/btc-insights",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          Accept: "text/event-stream",
          "Mcp-Session-Id": "indexer-session",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 7,
          method: "tools/call",
          params: { name: "get_network_overview", arguments: null },
        }),
      },
    );
    expect(response.status).toBe(402);
    const paymentRequired =
      response.headers.get("PAYMENT-REQUIRED") ||
      response.headers.get("payment-required");
    const decoded = decodePaymentRequiredHeader(paymentRequired!);
    expect((decoded.resource as { url?: string }).url).toBe(
      "https://worker.test/v1/paid/mcp/btc-insights",
    );
    const body = (await response.json()) as {
      id?: number;
      result?: { isError?: boolean; structuredContent?: unknown };
    };
    expect(body).not.toHaveProperty("error");
    expect(body.id).toBe(7);
    expect(body.result?.isError).toBe(true);
    expect(body.result?.structuredContent).toEqual(decoded);
    expect(response.headers.get("mcp-session-id")).toBeNull();
    expect(settleCalls).toBe(0);
  });

  it("keeps JSON-RPC -32602 for a tools/call with bad arguments", async () => {
    const response = await SELF.fetch(
      "https://worker.test/v1/paid/mcp/btc-insights",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: {
            name: "get_network_overview",
            arguments: { extra: true },
          },
        }),
      },
    );
    expect(response.status).toBe(400);
    const body = (await response.json()) as {
      error?: { code?: number };
    };
    expect(body.error?.code).toBe(-32602);
    expect(settleCalls).toBe(0);
  });

  it("returns 402 for unpaid GET and HEAD on the paid MCP resource", async () => {
    for (const method of ["GET", "HEAD"] as const) {
      const response = await SELF.fetch(
        "https://worker.test/v1/paid/mcp/btc-insights",
        { method },
      );
      expect(response.status, method).toBe(402);
      const paymentRequired =
        response.headers.get("PAYMENT-REQUIRED") ||
        response.headers.get("payment-required");
      expect(paymentRequired, method).toBeTruthy();
      const decoded = decodePaymentRequiredHeader(paymentRequired!);
      expect((decoded.resource as { url?: string }).url).toBe(
        "https://worker.test/v1/paid/mcp/btc-insights",
      );
      expect(
        (
          decoded.extensions as {
            bazaar?: { info?: { input?: { type?: string; method?: string } } };
          }
        )?.bazaar?.info?.input,
      ).toMatchObject({ type: "http", method: "POST" });
      expect(settleCalls).toBe(0);
    }
  });

  it.each(BTC_INSIGHTS_TOOLS.map((tool) => [tool.name, tool] as const))(
    "CDP indexer probe for %s returns 402 with ?tool= resource",
    async (_name, tool) => {
      expect(validateBtcInsightsArguments(tool.name, tool.example)).toBeNull();
      const response = await SELF.fetch(
        `https://worker.test/v1/paid/mcp/btc-insights?tool=${tool.name}`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: tool.name, arguments: tool.example },
          }),
        },
      );
      expect(response.status, tool.name).toBe(402);
      const paymentRequired =
        response.headers.get("PAYMENT-REQUIRED") ||
        response.headers.get("payment-required");
      expect(paymentRequired, tool.name).toBeTruthy();
      const decoded = decodePaymentRequiredHeader(paymentRequired!);
      expect((decoded.resource as { url?: string }).url).toBe(
        `https://worker.test/v1/paid/mcp/btc-insights?tool=${tool.name}`,
      );
      expect(decoded.resource).not.toHaveProperty("iconUrl");
      const input = (
        decoded.extensions as {
          bazaar?: {
            info?: {
              input?: {
                type?: string;
                transport?: string;
                toolName?: string;
                description?: string;
                inputSchema?: unknown;
                example?: unknown;
              };
            };
          };
        }
      )?.bazaar?.info?.input;
      expect(input?.type).toBe("mcp");
      expect(input?.transport).toBe("streamable-http");
      expect(input?.toolName).toBe(tool.name);
      expect(input?.description).toBe(
        `${PAID_MCP_PER_CALL_PRICE_SENTENCE} ${paidMcpBazaarCatalogDescription(tool)}`,
      );
      expect(input?.inputSchema).toEqual(tool.inputSchema);
      expect(input?.example).toEqual(tool.example);
      const body = (await response.json()) as {
        jsonrpc?: string;
        id?: number;
        error?: unknown;
        resource?: unknown;
        result?: {
          isError?: boolean;
          structuredContent?: unknown;
          content?: Array<{ type?: string; text?: string }>;
        };
      };
      expect(Object.keys(body).sort()).toEqual(["id", "jsonrpc", "result"]);
      expect(body.jsonrpc).toBe("2.0");
      expect(body.id).toBe(1);
      expect(body).not.toHaveProperty("error");
      expect(body).not.toHaveProperty("resource");
      expect(body.result?.isError).toBe(true);
      expect(body.result?.structuredContent).toEqual(decoded);
      expect(body.result?.content?.[0]?.type).toBe("text");
      expect(body.result?.content?.[0]?.text).toBe(JSON.stringify(decoded));
      expect(settleCalls).toBe(0);
      expect(verifyCalls).toBe(0);
    },
  );

  it("uses the same ?tool= URL for the challenge and rejects a mismatched query", async () => {
    const matched = await SELF.fetch(
      "https://worker.test/v1/paid/mcp/btc-insights?tool=get_network_overview",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: { name: "get_network_overview", arguments: {} },
        }),
      },
    );
    expect(matched.status).toBe(402);
    const matchedHeader =
      matched.headers.get("PAYMENT-REQUIRED") ||
      matched.headers.get("payment-required");
    const matchedDecoded = decodePaymentRequiredHeader(matchedHeader!);
    expect((matchedDecoded.resource as { url?: string }).url).toBe(
      "https://worker.test/v1/paid/mcp/btc-insights?tool=get_network_overview",
    );
    const input = (
      matchedDecoded.extensions as {
        bazaar?: { info?: { input?: { toolName?: string } } };
      }
    )?.bazaar?.info?.input;
    expect(input?.toolName).toBe("get_network_overview");
    const matchedBody = (await matched.json()) as {
      result?: { structuredContent?: { resource?: { url?: string } } };
    };
    expect(matchedBody.result?.structuredContent?.resource?.url).toBe(
      "https://worker.test/v1/paid/mcp/btc-insights?tool=get_network_overview",
    );

    const mismatched = await SELF.fetch(
      "https://worker.test/v1/paid/mcp/btc-insights?tool=get_network_hashrate",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 5,
          method: "tools/call",
          params: { name: "get_network_overview", arguments: {} },
        }),
      },
    );
    expect(mismatched.status).toBe(400);
    const mismatchedBody = (await mismatched.json()) as {
      id?: number;
      error?: { code?: number; message?: string };
    };
    expect(mismatchedBody.id).toBe(5);
    expect(mismatchedBody.error?.code).toBe(-32602);
    expect(mismatchedBody.error?.message).toContain("get_network_hashrate");
    expect(mismatchedBody.error?.message).toContain("get_network_overview");
    expect(mismatched.headers.get("PAYMENT-REQUIRED")).toBeNull();
    expect(settleCalls).toBe(0);
    expect(verifyCalls).toBe(0);
  });

  it("paid tools/call verifies+settles, grants session token, posts entitlement", async () => {
    const challenge = await SELF.fetch(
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
    expect(challenge.status).toBe(402);
    const paymentRequiredHeader =
      challenge.headers.get("PAYMENT-REQUIRED") ||
      challenge.headers.get("payment-required");
    expect(paymentRequiredHeader).toBeTruthy();
    const decoded = decodePaymentRequiredHeader(paymentRequiredHeader!);
    const accepts = decoded.accepts as Array<Record<string, unknown>>;
    expect(accepts.length).toBeGreaterThan(0);
    const accepted = accepts[0]!;

    const paymentPayload = {
      x402Version: 2,
      resource: decoded.resource,
      accepted,
      payload: {
        signature: "0x",
        authorization: {
          from: PAYER,
          to: accepted.payTo,
          value: accepted.amount,
          validAfter: "0",
          validBefore: "9999999999",
          nonce: "0x01",
        },
      },
    };

    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const paid = await SELF.fetch(
      "https://worker.test/v1/paid/mcp/btc-insights",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          "PAYMENT-SIGNATURE": encodePaymentSignatureHeader(
            paymentPayload as never,
          ),
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "get_network_overview", arguments: {} },
        }),
      },
    );

    const bazaarLogs = info.mock.calls
      .map((call) => String(call[0]))
      .filter((line) => line.includes("event=bazaar_extension"));
    info.mockRestore();
    expect(
      bazaarLogs.some(
        (line) =>
          line.includes("phase=settle") &&
          line.includes("outcome=accepted") &&
          line.includes("status=processing") &&
          line.includes("source=extension-responses"),
      ),
    ).toBe(true);
    expect(bazaarLogs.join("\n")).not.toContain("do-not-log");

    expect(paid.status).toBe(200);
    expect(paid.headers.get(SESSION_TOKEN_HEADER)).toBeNull();
    // Authoritative x402 settle proof for buyers (not JWT-only).
    const paymentResponse = paid.headers.get("PAYMENT-RESPONSE");
    expect(paymentResponse).toBeTruthy();
    expect(paymentResponse).not.toBe("forged-registry-settle");
    // Forged X-PAYMENT-RESPONSE must not ride beside Worker settle proof.
    expect(paid.headers.get("x-payment-response")).toBeNull();
    const decodedSettle = decodePaymentResponseHeader(paymentResponse!);
    expect(decodedSettle.success).toBe(true);
    expect(decodedSettle.transaction).toBe(TX.toLowerCase());
    expect(decodedSettle.network).toBe("eip155:84532");
    expect(decodedSettle).not.toHaveProperty("extensionResponses");
    expect(paid.headers.get("EXTENSION-RESPONSES")).toBeNull();
    expect(paid.headers.get("extension-responses")).toBeNull();
    expect(paid.headers.get("Cache-Control")).toBe("private, no-store");
    // Upstream mcp-session-id must stay Worker-internal.
    expect(paid.headers.get("mcp-session-id")).toBeNull();
    expect(verifyCalls).toBeGreaterThanOrEqual(1);
    expect(settleCalls).toBeGreaterThanOrEqual(1);
    // initialize + notifications/initialized + tools/call + DELETE teardown
    expect(registryHits).toBe(4);
    expect(intakePosts).toBe(1);
    // Gate 2 Q5: verify → registry 2xx → settle (no charge on registry deny).
    const verifyIdx = hopLog.indexOf("cdp-verify");
    const settleIdx = hopLog.indexOf("cdp-settle");
    const toolsIdx = hopLog.indexOf("registry-tools-call");
    const intakeIdx = hopLog.indexOf("entitlement-intake");
    expect(verifyIdx).toBeGreaterThan(-1);
    expect(toolsIdx).toBeGreaterThan(verifyIdx);
    expect(settleIdx).toBeGreaterThan(toolsIdx);
    expect(intakeIdx).toBeGreaterThan(settleIdx);
    // Workers-supported mitigation: forceRefresh Keycloak remint immediately
    // before registry initialize (Connection: close is ignored by Workers).
    const tokenIdx = hopLog
      .map((h, i) => (h === "keycloak-token" ? i : -1))
      .filter((i) => i >= 0);
    expect(tokenIdx.length).toBeGreaterThanOrEqual(2);
    const lastToken = tokenIdx[tokenIdx.length - 1]!;
    const initIdx = hopLog.indexOf("registry-initialize");
    expect(initIdx).toBeGreaterThan(-1);
    expect(initIdx).toBe(lastToken + 1);
    expect(hopLog.slice(initIdx, initIdx + 4)).toEqual([
      "registry-initialize",
      "registry-initialized",
      "registry-tools-call",
      "registry-delete",
    ]);
  });

  it("bare-URL payment settles one tools/call; second tool needs a new payment", async () => {
    const challenge = await SELF.fetch(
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
    expect(challenge.status).toBe(402);
    const paymentRequiredHeader =
      challenge.headers.get("PAYMENT-REQUIRED") ||
      challenge.headers.get("payment-required");
    const decoded = decodePaymentRequiredHeader(paymentRequiredHeader!);
    expect((decoded.resource as { url?: string }).url).toBe(
      "https://worker.test/v1/paid/mcp/btc-insights",
    );
    expect(
      (
        decoded.extensions as {
          bazaar?: { info?: { input?: { type?: string; method?: string } } };
        }
      )?.bazaar?.info?.input?.type,
    ).toBe("http");
    const accepts = decoded.accepts as Array<Record<string, unknown>>;
    const accepted = accepts[0]!;
    expect(accepted.amount).toBe("5000");
    const paymentPayload = {
      x402Version: 2,
      resource: decoded.resource,
      extensions: decoded.extensions,
      accepted,
      payload: {
        signature: "0x",
        authorization: {
          from: PAYER,
          to: accepted.payTo,
          value: accepted.amount,
          validAfter: "0",
          validBefore: "9999999999",
          nonce: "0xbarehttp01",
        },
      },
    };
    const signature = encodePaymentSignatureHeader(paymentPayload as never);
    const opened = await SELF.fetch(
      "https://worker.test/v1/paid/mcp/btc-insights",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          "PAYMENT-SIGNATURE": signature,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "get_network_overview", arguments: {} },
        }),
      },
    );
    expect(opened.status).toBe(200);
    expect(opened.headers.get(SESSION_TOKEN_HEADER)).toBeNull();
    expect(opened.headers.get("PAYMENT-RESPONSE")).toBeTruthy();
    expect(verifyCalls).toBe(1);
    expect(settleCalls).toBe(1);
    const verifyBody = facilitatorBodies.find((entry) =>
      entry.url.includes("/verify"),
    );
    const settleBody = facilitatorBodies.find((entry) =>
      entry.url.includes("/settle"),
    );
    expect(verifyBody?.body.paymentPayload?.resource?.url).toBe(
      "https://worker.test/v1/paid/mcp/btc-insights",
    );
    expect(
      verifyBody?.body.paymentPayload?.extensions?.bazaar?.info?.input?.type,
    ).toBe("http");
    expect(settleBody?.body.paymentPayload?.resource?.url).toBe(
      "https://worker.test/v1/paid/mcp/btc-insights",
    );
    expect(
      settleBody?.body.paymentPayload?.extensions?.bazaar?.info?.input?.type,
    ).toBe("http");
    const challengeDescription =
      (decoded.resource as { description?: string }).description ?? "";
    expect(challengeDescription).toBe(paidMcpBareHttpServerDescription());
    expect(challengeDescription.length).toBeGreaterThan(
      FACILITATOR_RESOURCE_DESCRIPTION_MAX_CHARS,
    );
    const nameEnum = (
      decoded.extensions as {
        bazaar?: {
          schema?: {
            properties?: {
              input?: {
                properties?: {
                  body?: {
                    properties?: {
                      params?: {
                        properties?: { name?: { enum?: string[] } };
                      };
                    };
                  };
                };
              };
            };
          };
        };
      }
    )?.bazaar?.schema?.properties?.input?.properties?.body?.properties?.params
      ?.properties?.name?.enum;
    expect(nameEnum?.length).toBe(8);
    const verifyDescription =
      verifyBody?.body.paymentPayload?.resource?.description ?? "";
    const settleDescription =
      settleBody?.body.paymentPayload?.resource?.description ?? "";
    expect(verifyDescription.length).toBe(
      FACILITATOR_RESOURCE_DESCRIPTION_MAX_CHARS,
    );
    expect(settleDescription.length).toBe(
      FACILITATOR_RESOURCE_DESCRIPTION_MAX_CHARS,
    );
    expect(challengeDescription.startsWith(verifyDescription)).toBe(true);
    expect(challengeDescription.startsWith(settleDescription)).toBe(true);
    expect(verifyDescription).not.toBe(challengeDescription);

    const tokenOnly = await SELF.fetch(
      "https://worker.test/v1/paid/mcp/btc-insights",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          [SESSION_TOKEN_HEADER]: "ignored-session-token",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: {
            name: "get_pool_hashrate",
            arguments: { currency_type: "BTC" },
          },
        }),
      },
    );
    expect(tokenOnly.status).toBe(402);
    expect(settleCalls).toBe(1);
    expect(verifyCalls).toBe(1);

    const sameDigest = await SELF.fetch(
      "https://worker.test/v1/paid/mcp/btc-insights",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          "PAYMENT-SIGNATURE": signature,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: {
            name: "get_pool_hashrate",
            arguments: { currency_type: "BTC" },
          },
        }),
      },
    );
    expect(sameDigest.status).toBe(402);
    const sameBody = (await sameDigest.json()) as { reason?: string };
    expect(sameBody.reason).toBe("payment_already_used");
    expect(settleCalls).toBe(1);

    const secondPayment = {
      ...paymentPayload,
      payload: {
        ...paymentPayload.payload,
        authorization: {
          ...paymentPayload.payload.authorization,
          nonce: "0xbarehttp02",
        },
      },
    };
    const second = await SELF.fetch(
      "https://worker.test/v1/paid/mcp/btc-insights",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          "PAYMENT-SIGNATURE": encodePaymentSignatureHeader(
            secondPayment as never,
          ),
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: {
            name: "get_pool_hashrate",
            arguments: { currency_type: "BTC" },
          },
        }),
      },
    );
    expect(second.status).toBe(200);
    expect(second.headers.get(SESSION_TOKEN_HEADER)).toBeNull();
    expect(settleCalls).toBe(2);
  });

  it("maps registry 403 to 424 without settle", async () => {
    const challenge = await SELF.fetch(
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
    expect(challenge.status).toBe(402);
    const paymentRequiredHeader =
      challenge.headers.get("PAYMENT-REQUIRED") ||
      challenge.headers.get("payment-required");
    const decoded = decodePaymentRequiredHeader(paymentRequiredHeader!);
    const accepts = decoded.accepts as Array<Record<string, unknown>>;
    const accepted = accepts[0]!;
    const paymentPayload = {
      x402Version: 2,
      resource: decoded.resource,
      accepted,
      payload: {
        signature: "0x",
        authorization: {
          from: PAYER,
          to: accepted.payTo,
          value: accepted.amount,
          validAfter: "0",
          validBefore: "9999999999",
          nonce: "0x02",
        },
      },
    };

    const originalFetchInner = globalThis.fetch;
    globalThis.fetch = (async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> => {
      const url = String(input instanceof Request ? input.url : input);
      if (
        url.startsWith(REGISTRY_PREFIX) ||
        url.includes("/registry/btc-insights")
      ) {
        const headers = new Headers(init?.headers);
        const mcpMethod = headers.get("Mcp-Method") ?? "";
        const httpMethod = (init?.method ?? "POST").toUpperCase();
        if (httpMethod === "DELETE") {
          hopLog.push("registry-delete");
          return new Response(null, { status: 405 });
        }
        if (mcpMethod === "initialize") {
          hopLog.push("registry-initialize");
          return Response.json(
            { jsonrpc: "2.0", id: "x402-mcp-init", result: { ok: true } },
            {
              status: 200,
              headers: { "mcp-session-id": "test-mcp-session" },
            },
          );
        }
        if (mcpMethod === "notifications/initialized") {
          hopLog.push("registry-initialized");
          return new Response(null, { status: 202 });
        }
        hopLog.push("registry-tools-call-403");
        return new Response("forbidden", { status: 403 });
      }
      return originalFetchInner(input, init);
    }) as typeof fetch;

    try {
      const paid = await SELF.fetch(
        "https://worker.test/v1/paid/mcp/btc-insights",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "Mcp-Method": "tools/call",
            "PAYMENT-SIGNATURE": encodePaymentSignatureHeader(
              paymentPayload as never,
            ),
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: "get_network_overview", arguments: {} },
          }),
        },
      );
      expect(paid.status).toBe(424);
      const body = (await paid.json()) as { error?: string };
      expect(body.error).toBe("registry_forbidden");
      expect(settleCalls).toBe(0);
      expect(intakePosts).toBe(0);
      expect(paid.headers.get(SESSION_TOKEN_HEADER)).toBeNull();
    } finally {
      globalThis.fetch = originalFetchInner;
    }
  });

  it("answers unpaid initialize locally under settle arm (no registry)", async () => {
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
    expect(settleCalls).toBe(0);
  });
});
