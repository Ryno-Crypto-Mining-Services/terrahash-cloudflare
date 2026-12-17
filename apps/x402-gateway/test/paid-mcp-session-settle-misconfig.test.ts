/**
 * Worker SELF: verify→registry→settle with entitlement reporter misconfigured
 * (flag on, intake incomplete). MCP already delivered → keep session grant
 * for free retry (Q5 paid_undelivered policy); do not fail-closed 503.
 */

import { SELF } from "cloudflare:test";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  decodePaymentRequiredHeader,
  encodePaymentSignatureHeader,
} from "@x402/core/http";
import { resetSessionCdpServerCacheForTests } from "../src/cdp-session-gate";
import { resetKeycloakClientCacheForTests } from "../src/index";
import { SESSION_TOKEN_HEADER } from "../src/upstream/headers";

// TA-345 L2: IdP host (*.localhost allowlisted) ≠ registry loopback.
const TOKEN_URL =
  "http://keycloak.localhost:9/realms/mcp-gateway/protocol/openid-connect/token";
const REGISTRY_PREFIX = "http://127.0.0.1:9/registry/btc-insights";
const TX = "0xcccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc";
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

describe("x402 gateway Worker (settle armed, entitlement misconfigured)", () => {
  const originalFetch = globalThis.fetch;
  let settleCalls = 0;
  let registryHits = 0;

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
        return Response.json({
          access_token: "test-kc-access-token",
          expires_in: 300,
          token_type: "Bearer",
        });
      }

      if (url.includes("/platform/v2/x402/supported")) {
        return Response.json(CDP_SUPPORTED);
      }
      if (url.includes("/platform/v2/x402/verify")) {
        return Response.json({ isValid: true, payer: PAYER });
      }
      if (url.includes("/platform/v2/x402/settle")) {
        settleCalls += 1;
        return Response.json({
          success: true,
          transaction: TX,
          network: "eip155:84532",
          payer: PAYER,
          amount: "10000",
        });
      }

      if (
        url.startsWith(REGISTRY_PREFIX) ||
        url.includes("/registry/btc-insights")
      ) {
        registryHits += 1;
        const mcpMethod = headers.get("Mcp-Method") ?? "";
        const httpMethod = (init?.method ?? "POST").toUpperCase();
        if (httpMethod === "DELETE") {
          return new Response(null, { status: 405 });
        }
        if (mcpMethod === "initialize") {
          return Response.json(
            { jsonrpc: "2.0", id: "x402-mcp-init", result: { ok: true } },
            {
              status: 200,
              headers: { "mcp-session-id": "test-mcp-session" },
            },
          );
        }
        if (mcpMethod === "notifications/initialized") {
          return new Response(null, { status: 202 });
        }
        return Response.json({ jsonrpc: "2.0", id: 1, result: { ok: true } });
      }

      return originalFetch(input, init);
    }) as typeof fetch;
  });

  beforeEach(() => {
    settleCalls = 0;
    registryHits = 0;
    resetKeycloakClientCacheForTests();
    resetSessionCdpServerCacheForTests();
  });

  afterAll(() => {
    globalThis.fetch = originalFetch;
    resetKeycloakClientCacheForTests();
    resetSessionCdpServerCacheForTests();
  });

  it("keeps session after settle when entitlement intake is misconfigured", async () => {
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

    const paid = await SELF.fetch(
      "https://worker.test/v1/paid/mcp/btc-insights",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          "PAYMENT-SIGNATURE": encodePaymentSignatureHeader({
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
          } as never),
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "get_network_overview", arguments: {} },
        }),
      },
    );

    expect(paid.status).toBe(200);
    expect(paid.headers.get(SESSION_TOKEN_HEADER)).toBeNull();
    expect(paid.headers.get("PAYMENT-RESPONSE")).toBeTruthy();
    expect(settleCalls).toBeGreaterThanOrEqual(1);
    expect(registryHits).toBeGreaterThanOrEqual(1);
  });
});
