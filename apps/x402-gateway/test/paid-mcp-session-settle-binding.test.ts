/**
 * TA-345: settle armed + same Keycloak/registry hostname + REGISTRY_GATEWAY
 * Fetcher → paid path succeeds via binding; Keycloak stays on public fetch.
 * Asserts binding receives initialize → initialized → tools/call → DELETE
 * (DELETE via waitUntil; drained with waitOnExecutionContext).
 */

import {
  createExecutionContext,
  env,
  waitOnExecutionContext,
} from "cloudflare:test";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  decodePaymentRequiredHeader,
  encodePaymentSignatureHeader,
} from "@x402/core/http";
import { resetSessionCdpServerCacheForTests } from "../src/cdp-session-gate";
import worker, { resetKeycloakClientCacheForTests } from "../src/index";
import { SESSION_TOKEN_HEADER } from "../src/upstream/headers";

const TOKEN_URL =
  "http://127.0.0.1:9/realms/mcp-gateway/protocol/openid-connect/token";
const INTAKE_URL =
  "https://origin.api.rynocrypto.com/v1/entitlement/cdp-settle";
const TX = "0xdddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd";
const PAYER = "0x0000000000000000000000000000000000000001";

type HopFetcherEnv = typeof env & {
  TA345_BINDING_HOPS: { fetch(input: RequestInfo | URL): Promise<Response> };
};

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

async function clearBindingHops(): Promise<void> {
  const hopsEnv = env as HopFetcherEnv;
  await hopsEnv.TA345_BINDING_HOPS.fetch(
    new Request("https://ta345-hops.test/", { method: "DELETE" }),
  );
}

async function readBindingHops(): Promise<string[]> {
  const hopsEnv = env as HopFetcherEnv;
  const res = await hopsEnv.TA345_BINDING_HOPS.fetch(
    "https://ta345-hops.test/",
  );
  return (await res.json()) as string[];
}

describe("x402 gateway Worker (settle + REGISTRY_GATEWAY binding)", () => {
  const originalFetch = globalThis.fetch;
  let settleCalls = 0;
  let intakePosts = 0;
  let publicRegistryHits = 0;
  let hopLog: string[] = [];

  beforeAll(() => {
    globalThis.fetch = (async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> => {
      const url = String(input instanceof Request ? input.url : input);

      if (url === TOKEN_URL || url.startsWith("http://127.0.0.1:9/realms/")) {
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
        hopLog.push("cdp-verify");
        return Response.json({ isValid: true, payer: PAYER });
      }
      if (url.includes("/platform/v2/x402/settle")) {
        settleCalls += 1;
        hopLog.push("cdp-settle");
        return Response.json({
          success: true,
          transaction: TX,
          network: "eip155:84532",
          payer: PAYER,
          amount: "10000",
        });
      }

      if (url.includes("/registry/")) {
        publicRegistryHits += 1;
        hopLog.push("public-registry-leak");
        return new Response("registry must use binding", { status: 500 });
      }

      if (url === INTAKE_URL) {
        intakePosts += 1;
        hopLog.push("entitlement-intake");
        return Response.json({
          kind: "granted",
          payment_id: `cdp:eip155:84532:settle:tx:${TX}`,
          entitlement_id: "ent-binding-1",
          reused: false,
        });
      }

      return originalFetch(input, init);
    }) as typeof fetch;
  });

  beforeEach(async () => {
    settleCalls = 0;
    intakePosts = 0;
    publicRegistryHits = 0;
    hopLog = [];
    await clearBindingHops();
    resetKeycloakClientCacheForTests();
    resetSessionCdpServerCacheForTests();
  });

  afterAll(() => {
    globalThis.fetch = originalFetch;
    resetKeycloakClientCacheForTests();
    resetSessionCdpServerCacheForTests();
  });

  it("paid tools/call uses REGISTRY_GATEWAY for initialize/tools/call/DELETE", async () => {
    const challengeCtx = createExecutionContext();
    const challenge = await worker.fetch(
      new Request("https://worker.test/v1/paid/mcp/btc-insights", {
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
      }),
      env,
      challengeCtx,
    );
    await waitOnExecutionContext(challengeCtx);
    expect(challenge.status).toBe(402);
    const paymentRequiredHeader =
      challenge.headers.get("PAYMENT-REQUIRED") ||
      challenge.headers.get("payment-required");
    expect(paymentRequiredHeader).toBeTruthy();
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
          nonce: "0x01",
        },
      },
    };

    await clearBindingHops();
    const paidCtx = createExecutionContext();
    const paid = await worker.fetch(
      new Request("https://worker.test/v1/paid/mcp/btc-insights", {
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
      }),
      env,
      paidCtx,
    );
    await waitOnExecutionContext(paidCtx);

    expect(paid.status).toBe(200);
    expect(paid.headers.get(SESSION_TOKEN_HEADER)).toBeNull();
    expect(paid.headers.get("PAYMENT-RESPONSE")).toBeTruthy();
    expect(settleCalls).toBeGreaterThanOrEqual(1);
    expect(intakePosts).toBe(1);
    expect(publicRegistryHits).toBe(0);
    expect(hopLog).not.toContain("public-registry-leak");
    expect(
      hopLog.filter((h) => h === "keycloak-token").length,
    ).toBeGreaterThanOrEqual(2);

    const bindingHops = await readBindingHops();
    expect(bindingHops).toEqual([
      "registry-initialize",
      "registry-initialized",
      "registry-tools-call",
      "registry-delete",
    ]);
  });
});
