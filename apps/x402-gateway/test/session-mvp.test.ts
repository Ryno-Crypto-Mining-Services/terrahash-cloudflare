import { decodePaymentResponseHeader } from "@x402/core/http";
import { encodePaymentSignatureHeader } from "@x402/core/http";
import { describe, expect, it, beforeEach, vi } from "vitest";
import type { PaymentPayload } from "@x402/core/types";
import { idpClientIdForKind } from "../src/env";
import {
  KeycloakClientCredentials,
  KEYCLOAK_CLIENT_AGENT,
  KEYCLOAK_CLIENT_MCP,
  assembleKeycloakMintScope,
} from "../src/idp/keycloak";
import {
  buildLayerBClaims,
  signLayerBJwt,
  verifyLayerBJwt,
  LAYER_B_AUD,
  LAYER_B_ISS,
} from "../src/layer-b-jwt";
import {
  classifyMethod,
  parseJsonRpcBody,
  assertMethodHeaderMatch,
  acceptsJson,
} from "../src/mcp-method";
import {
  validatePaidRoutes,
  findPaidRoute,
  withPaidRouteEnvOverrides,
} from "../src/paid-routes";
import {
  paymentPayloadIdempotencyKey,
  settleCacheKey,
} from "../src/cdp-session-gate";
import {
  createChallengeOnlyPaymentGate,
  createHeaderMockPaymentGate,
  createStubPaymentGate,
  handlePaidSessionRequest,
  resetFreeRateWindowForTests,
  resetUnpaidProbeLogBudgetForTests,
  resetIdpRemintRateWindowForTests,
  resetOpeningHopInflightForTests,
  openingHopInflightHasForTests,
  idpRemintGlobalCapForTests,
  idpRemintGlobalCountForTests,
} from "../src/session-handler";
import type { SessionPaymentGate } from "../src/session-handler";
import { createInMemoryDurableSessionStore } from "../src/durable-session-store";
import { InMemorySessionStore } from "../src/session-store";
import type { SessionStore } from "../src/session-store";
import {
  sanitizeUpstreamResponseHeaders,
  stripCallerIdentityHeaders,
  createRegistryOutboundHeaders,
  A2A_PROTOCOL_VERSION,
  A2A_VERSION_HEADER,
  REGISTRY_AGENT_ACCEPT,
  REGISTRY_UPSTREAM_ACCEPT,
  REQUEST_ID_HEADER,
  SIGNED_PAYMENT_HEADER,
  SESSION_TOKEN_HEADER,
  buildSignedPaymentHeader,
  verifySignedPaymentHeader,
} from "../src/upstream/headers";
import {
  isAllowedRegistryBaseUrl,
  RegistryGatewayForwarder,
} from "../src/upstream/registryGateway";
import type { UpstreamForwarder } from "../src/upstream/types";
import type { PaidRouteRow } from "../src/paid-routes";
import paidRoutesJson from "../config/paid-routes.json";

const SIGNING_KEY = "test-session-signing-key-not-a-secret-for-ci";
const PAYMENT_KEY = "test-payment-context-key";

function enabledRow(overrides: Partial<PaidRouteRow> = {}): PaidRouteRow {
  return {
    slug: "dummy-fixture",
    kind: "mcp",
    price: "$0.01",
    network: "eip155:84532",
    enabled: true,
    gatewayPath: "/dummy-fixture",
    sessionWindowSeconds: 600,
    sessionCallCap: 5,
    sessionRateLimit: 10,
    requiredScope: "mcp-servers-restricted/dummy-fixture",
    allowedTools: [
      "fixture_tool",
      "get_network_overview",
      "get_network_hashrate",
    ],
    ...overrides,
  };
}

function mockIdp(accessToken = "kc-token"): KeycloakClientCredentials {
  return new KeycloakClientCredentials({
    tokenUrl: "http://127.0.0.1:9/token",
    kind: "mcp",
    scope: "mcp-servers-restricted/dummy-fixture",
    clientSecret: "dummy",
    fetchImpl: async () =>
      new Response(
        JSON.stringify({ access_token: accessToken, expires_in: 300 }),
        { status: 200 },
      ),
  });
}

function mockForwarder(
  handler: (ctx: unknown, req: Request) => Promise<Response> | Response,
): UpstreamForwarder {
  return {
    forward: async (ctx, req) => handler(ctx, req),
  };
}

function rpc(method: string, extra: Record<string, unknown> = {}): string {
  const body: Record<string, unknown> = {
    jsonrpc: "2.0",
    id: 1,
    method,
    ...extra,
  };
  if (method === "tools/call" && body.params === undefined) {
    body.params = { name: "fixture_tool", arguments: {} };
  }
  return JSON.stringify(body);
}

describe("paid-routes schema", () => {
  it("accepts checked-in table with enabled=false defaults", () => {
    const result = validatePaidRoutes(paidRoutesJson);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.rows.every((r) => r.enabled === false)).toBe(true);
      const btc = result.rows.find(
        (row) => row.kind === "mcp" && row.slug === "btc-insights",
      );
      expect(btc?.sessionCallCap).toBe(10);
      expect(btc?.sessionWindowSeconds).toBe(3600);
    }
  });

  it("rejects missing session fields", () => {
    const result = validatePaidRoutes([
      {
        slug: "x",
        kind: "mcp",
        price: "$0.01",
        network: "eip155:84532",
        enabled: false,
        gatewayPath: "/x",
        requiredScope: "mcp-servers-restricted/x",
      },
    ]);
    expect(result.ok).toBe(false);
  });

  it("requires allowedTools for kind=mcp", () => {
    const result = validatePaidRoutes([
      {
        slug: "x",
        kind: "mcp",
        price: "$0.01",
        network: "eip155:84532",
        enabled: false,
        gatewayPath: "/x",
        sessionWindowSeconds: 600,
        sessionCallCap: 5,
        sessionRateLimit: 2,
        requiredScope: "mcp-servers-restricted/x",
      },
    ]);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(
        result.errors.some((e) => e.includes("allowedTools is required")),
      ).toBe(true);
    }
  });

  it("rejects unrestricted scope", () => {
    const result = validatePaidRoutes([
      {
        ...enabledRow({
          requiredScope: "mcp-servers-unrestricted/read",
          enabled: false,
        }),
      },
    ]);
    expect(result.ok).toBe(false);
  });

  it("finds by kind/slug", () => {
    const rows = [enabledRow()];
    expect(findPaidRoute(rows, "mcp", "dummy-fixture")?.slug).toBe(
      "dummy-fixture",
    );
    expect(findPaidRoute(rows, "agent", "dummy-fixture")).toBeNull();
  });

  it("env override enables mcp:btc-insights without mutating other rows", () => {
    const result = validatePaidRoutes(paidRoutesJson);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    const unchanged = withPaidRouteEnvOverrides(result.rows, {});
    expect(unchanged).toBe(result.rows);
    expect(findPaidRoute(unchanged, "mcp", "btc-insights")?.enabled).toBe(
      false,
    );

    const overlay = withPaidRouteEnvOverrides(result.rows, {
      enableBtcInsights: true,
    });
    expect(overlay).not.toBe(result.rows);
    expect(findPaidRoute(overlay, "mcp", "btc-insights")?.enabled).toBe(true);
    expect(
      findPaidRoute(overlay, "mcp", "profitability-advisor")?.enabled,
    ).toBe(false);
    expect(findPaidRoute(overlay, "mcp", "dummy-fixture")?.enabled).toBe(false);
    // Checked-in table stays fail-closed.
    expect(findPaidRoute(result.rows, "mcp", "btc-insights")?.enabled).toBe(
      false,
    );
  });

  it("env override remaps btc-insights network + Exact price for mainnet", () => {
    const result = validatePaidRoutes(paidRoutesJson);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    const overlay = withPaidRouteEnvOverrides(result.rows, {
      enableBtcInsights: true,
      network: "eip155:8453",
      sessionPrice: "$0.005",
    });
    const btc = findPaidRoute(overlay, "mcp", "btc-insights");
    expect(btc?.enabled).toBe(true);
    expect(btc?.network).toBe("eip155:8453");
    expect(btc?.price).toBe("$0.005");
    // Checked-in table unchanged (already $0.005 on Sepolia row).
    expect(findPaidRoute(result.rows, "mcp", "btc-insights")?.network).toBe(
      "eip155:84532",
    );
    expect(findPaidRoute(result.rows, "mcp", "btc-insights")?.price).toBe(
      "$0.005",
    );
  });
});

describe("mcp method classification", () => {
  it("classifies free and session-opening methods", () => {
    expect(classifyMethod("initialize", "mcp").kind).toBe("free");
    expect(classifyMethod("server/discover", "mcp").kind).toBe("free");
    expect(classifyMethod("server/discover", "agent").kind).toBe(
      "session_continuing",
    );
    expect(classifyMethod("tools/list", "mcp").kind).toBe("free");
    expect(classifyMethod("notifications/initialized", "mcp").kind).toBe(
      "free",
    );
    expect(classifyMethod("notifications/cancelled", "mcp").kind).toBe(
      "session_continuing",
    );
    expect(classifyMethod("notifications/progress", "mcp").kind).toBe(
      "session_continuing",
    );
    expect(classifyMethod("notifications/unknown", "mcp").kind).toBe(
      "session_continuing",
    );
    expect(classifyMethod("tools/call", "mcp").kind).toBe("session_opening");
    expect(classifyMethod("tasks/get", "agent").kind).toBe(
      "session_continuing",
    );
    expect(classifyMethod("tasks/cancel", "agent").kind).toBe(
      "session_continuing",
    );
    expect(classifyMethod("message/send", "agent").kind).toBe(
      "session_opening",
    );
  });

  it("rejects batches and method mismatches; SSE-only Accept is not JSON", () => {
    expect(parseJsonRpcBody([{ method: "ping" }]).ok).toBe(false);
    expect(assertMethodHeaderMatch("ping", "tools/call").ok).toBe(false);
    expect(acceptsJson("text/event-stream")).toBe(false);
    expect(acceptsJson("application/json, text/event-stream")).toBe(true);
    expect(acceptsJson("application/json;q=0, text/event-stream")).toBe(false);
  });
});

describe("Layer B JWT", () => {
  it("signs and verifies; rejects wrong slug/price/expiry", async () => {
    const claims = buildLayerBClaims({
      payerCaip10: "eip155:84532:0xabc",
      kind: "mcp",
      slug: "dummy-fixture",
      price: "$0.01",
      settleRef:
        "tx:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      grantId: "g1",
      windowSeconds: 60,
      cap: 5,
      nowSec: 1_700_000_000,
    });
    expect(claims.iss).toBe(LAYER_B_ISS);
    expect(claims.aud).toBe(LAYER_B_AUD);
    const jwt = await signLayerBJwt(claims, SIGNING_KEY);
    const ok = await verifyLayerBJwt(
      jwt,
      SIGNING_KEY,
      { kind: "mcp", slug: "dummy-fixture", price: "$0.01" },
      1_700_000_010,
    );
    expect(ok.ok).toBe(true);

    const wrongSlug = await verifyLayerBJwt(
      jwt,
      SIGNING_KEY,
      { kind: "mcp", slug: "other", price: "$0.01" },
      1_700_000_010,
    );
    expect(wrongSlug.ok).toBe(false);

    const wrongPrice = await verifyLayerBJwt(
      jwt,
      SIGNING_KEY,
      { kind: "mcp", slug: "dummy-fixture", price: "$0.02" },
      1_700_000_010,
    );
    expect(wrongPrice.ok).toBe(false);
    if (!wrongPrice.ok) {
      expect(wrongPrice.reason).toBe("layer_b_price_mismatch");
      expect(wrongPrice.claims?.price).toBe("$0.01");
      expect(wrongPrice.claims?.exp).toBe(1_700_000_060);
    }

    const expired = await verifyLayerBJwt(
      jwt,
      SIGNING_KEY,
      { kind: "mcp", slug: "dummy-fixture", price: "$0.01" },
      1_700_000_100,
    );
    expect(expired.ok).toBe(false);
  });
});

describe("Keycloak client", () => {
  it("uses x402-worker-mcp / x402-worker-agent client ids", () => {
    expect(KEYCLOAK_CLIENT_MCP).toBe("x402-worker-mcp");
    expect(KEYCLOAK_CLIENT_AGENT).toBe("x402-worker-agent");
  });

  it("honors X402_IDP_CLIENT_ID_MCP / AGENT env overrides", () => {
    expect(idpClientIdForKind({}, "mcp")).toBe("");
    expect(idpClientIdForKind({}, "agent")).toBe("");
    expect(
      idpClientIdForKind({ X402_IDP_CLIENT_ID_MCP: "custom-mcp" }, "mcp"),
    ).toBe("custom-mcp");
    expect(
      idpClientIdForKind({ X402_IDP_CLIENT_ID_AGENT: "custom-agent" }, "agent"),
    ).toBe("custom-agent");
  });

  it("prefers private_key_jwt mint over secret", async () => {
    const pair = await crypto.subtle.generateKey(
      {
        name: "RSASSA-PKCS1-v1_5",
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: "SHA-256",
      },
      true,
      ["sign", "verify"],
    );
    const pkcs8 = await crypto.subtle.exportKey("pkcs8", pair.privateKey);
    const bytes = new Uint8Array(pkcs8);
    let binary = "";
    for (const b of bytes) {
      binary += String.fromCharCode(b);
    }
    const b64 = btoa(binary);
    const lines = b64.match(/.{1,64}/g) ?? [b64];
    const privateKeyPem = `-----BEGIN PRIVATE KEY-----\n${lines.join("\n")}\n-----END PRIVATE KEY-----`;

    let body = "";
    let tokenHeaders: Headers | null = null;
    const client = new KeycloakClientCredentials({
      tokenUrl: "http://127.0.0.1:9/token",
      issuer: "https://example.test/realms/mcp-gateway",
      kind: "mcp",
      scope: "mcp-servers-restricted/x",
      privateKeyPem,
      clientSecret: "should-not-send",
      fetchImpl: async (_url, init) => {
        body = String(init?.body ?? "");
        tokenHeaders = new Headers(init?.headers);
        return new Response(
          JSON.stringify({ access_token: "t", expires_in: 60 }),
          { status: 200 },
        );
      },
    });
    const result = await client.getAccessToken();
    expect(result.ok).toBe(true);
    expect(body).toContain("client_assertion=");
    expect(body).toContain("client_assertion_type=");
    expect(body).not.toContain("client_secret=");
    // Workers ignore outbound Connection — do not set it as mitigation.
    expect(tokenHeaders).not.toBeNull();
    expect(tokenHeaders!.get("connection")).toBeNull();
  });

  it("forceRefresh bypasses isolate token cache", async () => {
    let hits = 0;
    const client = new KeycloakClientCredentials({
      tokenUrl: "http://127.0.0.1:9/token",
      kind: "mcp",
      scope: "mcp-servers-restricted/x",
      clientSecret: "local-test-secret",
      fetchImpl: async () => {
        hits += 1;
        return new Response(
          JSON.stringify({
            access_token: `t-${hits}`,
            expires_in: 300,
          }),
          { status: 200 },
        );
      },
    });
    const first = await client.getAccessToken();
    const cached = await client.getAccessToken();
    const refreshed = await client.getAccessToken(undefined, {
      forceRefresh: true,
    });
    expect(first.ok && cached.ok && refreshed.ok).toBe(true);
    if (!first.ok || !cached.ok || !refreshed.ok) {
      return;
    }
    expect(hits).toBe(2);
    expect(cached.accessToken).toBe(first.accessToken);
    expect(refreshed.accessToken).toBe("t-2");
  });

  it("peekCachedAccessToken is cache-only (no network)", async () => {
    let hits = 0;
    const client = new KeycloakClientCredentials({
      tokenUrl: "http://127.0.0.1:9/token",
      kind: "mcp",
      scope: "mcp-servers-restricted/x",
      clientSecret: "local-test-secret",
      fetchImpl: async () => {
        hits += 1;
        return new Response(
          JSON.stringify({ access_token: "cached-t", expires_in: 300 }),
          { status: 200 },
        );
      },
    });
    expect(client.peekCachedAccessToken().ok).toBe(false);
    const minted = await client.getAccessToken();
    expect(minted.ok).toBe(true);
    const peeked = client.peekCachedAccessToken();
    expect(peeked.ok).toBe(true);
    if (peeked.ok) {
      expect(peeked.accessToken).toBe("cached-t");
    }
    expect(hits).toBe(1);
    client.clearCache();
    expect(client.peekCachedAccessToken().ok).toBe(false);
    expect(hits).toBe(1);
  });

  it("fails closed when credentials missing", async () => {
    const client = new KeycloakClientCredentials({
      tokenUrl: "http://127.0.0.1:9/token",
      kind: "agent",
      scope: "mcp-servers-restricted/x",
      fetchImpl: async () => new Response("no", { status: 500 }),
    });
    const result = await client.getAccessToken();
    expect(result.ok).toBe(false);
  });
});

describe("upstream headers + allowlist", () => {
  it("strips identity/payment headers", () => {
    const h = new Headers({
      Authorization: "Bearer forged",
      "X-Autopilot-Tenant": "evil",
      "PAYMENT-CONTEXT": "jwt",
      "CF-Access-Client-Id": "x",
      "CF-Ray": "a656343b3802d61c",
      "CF-Connecting-IP": "1.2.3.4",
      Connection: "Keep-Alive",
      "Accept-Encoding": "gzip, br",
      "X-Forwarded-User": "evil",
      "X-Forwarded-Email": "evil@example.com",
      "X-Forwarded-Preferred-Username": "evil",
      "X-Forwarded-Access-Token": "stolen",
      "X-Forwarded-Host": "evil.example",
      "X-Forwarded-For": "1.2.3.4",
      "X-Forwarded-Proto": "https",
      Forwarded: "for=1.2.3.4",
      "X-Real-IP": "1.2.3.4",
      "Mcp-Session-Id": "victim-session",
      "Proxy-Authorization": "Basic YWRtaW46eA==",
      "X-User-Id": "attacker",
      "X-Scope": "admin",
      "Content-Type": "application/json",
      [SIGNED_PAYMENT_HEADER]: "forged",
    });
    const stripped = stripCallerIdentityHeaders(h);
    expect(stripped.get("authorization")).toBeNull();
    expect(stripped.get("x-autopilot-tenant")).toBeNull();
    expect(stripped.get("payment-context")).toBeNull();
    expect(stripped.get("cf-ray")).toBeNull();
    expect(stripped.get("cf-connecting-ip")).toBeNull();
    expect(stripped.get("connection")).toBeNull();
    expect(stripped.get("accept-encoding")).toBeNull();
    expect(stripped.get("x-forwarded-user")).toBeNull();
    expect(stripped.get("x-forwarded-email")).toBeNull();
    expect(stripped.get("x-forwarded-preferred-username")).toBeNull();
    expect(stripped.get("x-forwarded-access-token")).toBeNull();
    expect(stripped.get("x-forwarded-host")).toBeNull();
    expect(stripped.get("x-forwarded-for")).toBeNull();
    expect(stripped.get("x-forwarded-proto")).toBeNull();
    expect(stripped.get("forwarded")).toBeNull();
    expect(stripped.get("x-real-ip")).toBeNull();
    expect(stripped.get("mcp-session-id")).toBeNull();
    expect(stripped.get("proxy-authorization")).toBeNull();
    expect(stripped.get("x-user-id")).toBeNull();
    expect(stripped.get("x-scope")).toBeNull();
    expect(stripped.get("content-type")).toBe("application/json");
    expect(stripped.get(SIGNED_PAYMENT_HEADER.toLowerCase())).toBeNull();
  });

  it("builds Worker-authored MCP registry outbound headers without Connection", () => {
    const headers = createRegistryOutboundHeaders("rid-outbound", "mcp");
    expect(headers.get("accept")).toBe(REGISTRY_UPSTREAM_ACCEPT);
    expect(headers.get("connection")).toBeNull();
    expect(headers.get("content-type")).toBe("application/json");
    expect(headers.get(REQUEST_ID_HEADER)).toBe("rid-outbound");
    expect(headers.get("authorization")).toBeNull();
    expect(headers.get("user-agent")).toBeNull();
    expect(headers.get(A2A_VERSION_HEADER)).toBeNull();
  });

  it("builds Worker-authored agent outbound headers with A2A-Version (AppSec L1)", () => {
    const headers = createRegistryOutboundHeaders("rid-agent", "agent");
    expect(headers.get("accept")).toBe(REGISTRY_AGENT_ACCEPT);
    expect(headers.get("content-type")).toBe("application/json");
    expect(headers.get(A2A_VERSION_HEADER)).toBe(A2A_PROTOCOL_VERSION);
    expect(headers.get("connection")).toBeNull();
    expect(headers.get(REQUEST_ID_HEADER)).toBe("rid-agent");
  });

  it("agent forward attaches A2A-Version and JSON Accept (not MCP dual)", async () => {
    let seenAccept: string | null = null;
    let seenA2a: string | null = null;
    let seenClientA2a: string | null = "sentinel";
    const forwarder = new RegistryGatewayForwarder({
      baseUrl: "http://127.0.0.1:9",
      paymentAud: "aud",
      signingKey: "payment-context-signing-key-for-tests!!",
      fetchImpl: async (_url, init) => {
        const headers = new Headers(init?.headers);
        seenAccept = headers.get("accept");
        seenA2a = headers.get(A2A_VERSION_HEADER);
        seenClientA2a = headers.get("x-client-a2a");
        return new Response("{}", { status: 200 });
      },
    });
    await forwarder.forward(
      {
        requestId: "rid-agent-fwd",
        kind: "agent",
        slug: "dummy-fixture",
        gatewayPath: "/agents/dummy-fixture/",
        idpAccessToken: "kc",
      },
      new Request("https://worker.test/v1/paid/agent/dummy-fixture", {
        method: "POST",
        headers: {
          Accept: "application/a2a+json",
          "A2A-Version": "1.0",
          "content-type": "application/json",
          "x-client-a2a": "client-should-not-leak",
          "Mcp-Method": "message/send",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "message/send",
          params: {},
        }),
      }),
    );
    expect(seenAccept).toBe(REGISTRY_AGENT_ACCEPT);
    expect(seenA2a).toBe(A2A_PROTOCOL_VERSION);
    expect(seenClientA2a).toBeNull();
  });

  it("strips client A2A-Version from identity strip path", () => {
    const stripped = stripCallerIdentityHeaders(
      new Headers({
        "A2A-Version": "1.0",
        "A2A-Extensions": "https://evil.example/x",
        "Content-Type": "application/json",
      }),
    );
    expect(stripped.get("a2a-version")).toBeNull();
    expect(stripped.get("a2a-extensions")).toBeNull();
    expect(stripped.get("content-type")).toBe("application/json");
  });

  it("sanitizes upstream response cookies/CORS/Access headers", () => {
    const source = new Headers({
      "Content-Type": "application/json",
      "Set-Cookie": "CF_Authorization=x; Path=/",
      "Mcp-Session-Id": "upstream-session",
      "Cf-Access-Jwt-Assertion": "leak",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Credentials": "true",
      "PAYMENT-RESPONSE": "forged-v2-settle",
      "X-PAYMENT-RESPONSE": "forged-v1-settle",
      "X-TerraHash-Session-Calls-Remaining": "99",
      "X-TerraHash-Session-Expires-At": "2099-01-01T00:00:00.000Z",
    });
    const sanitized = sanitizeUpstreamResponseHeaders(source);
    expect(sanitized.get("content-type")).toBe("application/json");
    expect(sanitized.get("set-cookie")).toBeNull();
    expect(sanitized.get("mcp-session-id")).toBeNull();
    expect(sanitized.get("cf-access-jwt-assertion")).toBeNull();
    expect(sanitized.get("access-control-allow-origin")).toBeNull();
    expect(sanitized.get("access-control-allow-credentials")).toBeNull();
    expect(sanitized.get("payment-response")).toBeNull();
    expect(sanitized.get("x-payment-response")).toBeNull();
    expect(sanitized.get("x-terrahash-session-calls-remaining")).toBeNull();
    expect(sanitized.get("x-terrahash-session-expires-at")).toBeNull();
  });

  it("strips registry-injected settle headers on free hop", async () => {
    resetFreeRateWindowForTests();
    const forged = "forged-origin-payment-response";
    const res = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          Accept: "application/json",
          "Mcp-Method": "tools/list",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      }),
      "rid-free-settle-inject",
      {
        rows: [enabledRow()],
        store: new InMemorySessionStore(),
        forwarder: mockForwarder(
          () =>
            new Response(JSON.stringify({ ok: true }), {
              status: 200,
              headers: {
                "content-type": "application/json",
                "PAYMENT-RESPONSE": forged,
                "X-PAYMENT-RESPONSE": forged,
              },
            }),
        ),
        idpFor: () => mockIdp(),
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
        allowFreeForward: true,
      },
    );
    expect(res?.status).toBe(200);
    expect(res?.headers.get("payment-response")).toBeNull();
    expect(res?.headers.get("x-payment-response")).toBeNull();
    expect(res?.headers.get(SESSION_TOKEN_HEADER)).toBeNull();
  });

  it("strips registry-injected settle headers on paid hop; keeps Worker PAYMENT-RESPONSE", async () => {
    resetFreeRateWindowForTests();
    const forged = "forged-origin-payment-response";
    const settleTx =
      "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
    const res = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          Accept: "application/json",
          "Mcp-Method": "tools/call",
          "X-Mock-Payment": `eip155:84532:0xabc|tx:${settleTx}|idem-settle-strip`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "fixture_tool", arguments: {} },
        }),
      }),
      "rid-paid-settle-inject",
      {
        rows: [enabledRow()],
        store: new InMemorySessionStore(),
        forwarder: mockForwarder(
          () =>
            new Response(JSON.stringify({ ok: true }), {
              status: 200,
              headers: {
                "content-type": "application/json",
                "PAYMENT-RESPONSE": forged,
                "X-PAYMENT-RESPONSE": forged,
              },
            }),
        ),
        idpFor: () => mockIdp(),
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );
    expect(res?.status).toBe(200);
    expect(res?.headers.get(SESSION_TOKEN_HEADER)).toBeNull();
    const paymentResponse = res?.headers.get("PAYMENT-RESPONSE");
    expect(paymentResponse).toBeTruthy();
    expect(paymentResponse).not.toBe(forged);
    // Forged X-PAYMENT-RESPONSE must never pass through beside a valid tx: settle_ref.
    expect(res?.headers.get("x-payment-response")).toBeNull();
    const decoded = decodePaymentResponseHeader(paymentResponse!);
    expect(decoded.success).toBe(true);
    expect(decoded.transaction).toBe(settleTx.toLowerCase());
    expect(decoded.network).toBe("eip155:84532");
    expect(res?.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("token-only reuse is 402; same paydigest is payment_already_used (CISO F2)", async () => {
    resetFreeRateWindowForTests();
    resetOpeningHopInflightForTests();
    const settleTx =
      "0xdddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd";
    const store = new InMemorySessionStore();
    const open = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          "X-Mock-Payment": `eip155:84532:0xabc|tx:${settleTx}|idem-f2-open`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "fixture_tool", arguments: {} },
        }),
      }),
      "rid-f2-open",
      {
        rows: [enabledRow()],
        store,
        forwarder: mockForwarder(() => new Response("ok")),
        idpFor: () => mockIdp(),
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );
    expect(open?.status).toBe(200);
    expect(open?.headers.get("PAYMENT-RESPONSE")).toBeTruthy();
    expect(open?.headers.get(SESSION_TOKEN_HEADER)).toBeNull();

    const tokenOnly = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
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
          params: { name: "fixture_tool", arguments: {} },
        }),
      }),
      "rid-f2-token-only",
      {
        rows: [enabledRow()],
        store,
        forwarder: mockForwarder(() => new Response("ok")),
        idpFor: () => mockIdp(),
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );
    expect(tokenOnly?.status).toBe(402);
    expect(tokenOnly?.headers.get("PAYMENT-RESPONSE")).toBeNull();
    expect(tokenOnly?.headers.get(SESSION_TOKEN_HEADER)).toBeNull();

    const sameDigest = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          "X-Mock-Payment": `eip155:84532:0xabc|tx:${settleTx}|idem-f2-open`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: { name: "fixture_tool", arguments: {} },
        }),
      }),
      "rid-f2-same-digest",
      {
        rows: [enabledRow()],
        store,
        forwarder: mockForwarder(() => new Response("ok")),
        idpFor: () => mockIdp(),
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );
    expect(sameDigest?.status).toBe(402);
    const sameBody = (await sameDigest?.json()) as { reason?: string };
    expect(sameBody.reason).toBe("payment_already_used");
    expect(sameDigest?.headers.get("PAYMENT-RESPONSE")).toBeNull();
    expect(sameDigest?.headers.get(SESSION_TOKEN_HEADER)).toBeNull();
  });

  it("allowlists registry base URLs", () => {
    expect(isAllowedRegistryBaseUrl("https://mcp-gateway.example/")).toBe(true);
    expect(isAllowedRegistryBaseUrl("http://127.0.0.1:8080/")).toBe(true);
    // Build userinfo via URL API so the source has no credential-shaped literal.
    const withUserinfo = new URL("https://example.com/");
    withUserinfo.username = "scanner";
    withUserinfo.password = "fixture";
    expect(isAllowedRegistryBaseUrl(withUserinfo.toString())).toBe(false);
    expect(isAllowedRegistryBaseUrl("http://example.com/")).toBe(false);
  });

  it("signs and verifies payer/settle header", async () => {
    const raw = await buildSignedPaymentHeader({
      slug: "dummy-fixture",
      payer: "eip155:84532:0xabc",
      settleRef: "tx:ab",
      sessionExp: 1_700_000_600,
      aud: "terrahash-registry-gateway",
      signingKey: PAYMENT_KEY,
    });
    const at = { nowSec: 1_700_000_100 };
    const verified = await verifySignedPaymentHeader(
      raw,
      PAYMENT_KEY,
      "terrahash-registry-gateway",
      at,
    );
    expect(verified?.slug).toBe("dummy-fixture");
    expect(
      await verifySignedPaymentHeader(
        raw,
        "wrong",
        "terrahash-registry-gateway",
        at,
      ),
    ).toBeNull();
  });
});

describe("session handler acceptance", () => {
  beforeEach(() => {
    resetFreeRateWindowForTests();
    resetIdpRemintRateWindowForTests();
  });

  it("returns 404 for unknown and disabled rows (no 402)", async () => {
    const deps = {
      rows: [enabledRow({ enabled: false })],
      store: new InMemorySessionStore(),
      forwarder: mockForwarder(() => new Response("ok")),
      idpFor: () => mockIdp(),
      paymentGate: createHeaderMockPaymentGate(),
      sessionSigningKey: SIGNING_KEY,
    };
    const disabled = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: rpc("tools/call"),
      }),
      "rid-1",
      deps,
    );
    expect(disabled?.status).toBe(404);

    const unknown = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/no-such", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: rpc("tools/call"),
      }),
      "rid-2",
      deps,
    );
    expect(unknown?.status).toBe(404);
  });

  it("staging env overlay opens disabled btc-insights (402 unpaid, not 404)", async () => {
    const table = validatePaidRoutes(paidRoutesJson);
    expect(table.ok).toBe(true);
    if (!table.ok) {
      return;
    }
    const rows = withPaidRouteEnvOverrides(table.rows, {
      enableBtcInsights: true,
    });
    const res = await handlePaidSessionRequest(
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
          params: {
            name: "get_pool_hashrate",
            arguments: { currency_type: "BTC" },
          },
        }),
      }),
      "rid-btc-overlay",
      {
        rows,
        store: new InMemorySessionStore(),
        forwarder: mockForwarder(() => new Response("ok")),
        idpFor: () => mockIdp(),
        paymentGate: createChallengeOnlyPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );
    expect(res?.status).toBe(402);
    const body = (await res?.json()) as {
      error?: string;
      session?: { call_cap?: number };
      accepts?: { description?: string };
    };
    expect(body.error).toBe("payment_required");
    expect(body.session).toBeUndefined();
    expect(body.accepts?.description).toContain(
      "$0.005 USDC per tool call. Each tools/call requires its own payment.",
    );
  });

  it("unpaid empty POST challenges 402 before JSON-RPC body validation", async () => {
    let idpCalls = 0;
    const baseIdp = mockIdp();
    const originalGet = baseIdp.getAccessToken.bind(baseIdp);
    baseIdp.getAccessToken = (async (...args) => {
      idpCalls += 1;
      return originalGet(...args);
    }) as typeof baseIdp.getAccessToken;

    const deps = {
      rows: [enabledRow()],
      store: new InMemorySessionStore(),
      forwarder: mockForwarder(() => new Response("should-not-forward")),
      idpFor: () => baseIdp,
      paymentGate: createChallengeOnlyPaymentGate(),
      sessionSigningKey: SIGNING_KEY,
    };

    const empty = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "",
      }),
      "rid-empty-post",
      deps,
    );
    expect(empty?.status).toBe(402);
    const emptyBody = (await empty?.json()) as {
      error?: string;
      accepts?: { resource?: string; price?: string };
    };
    expect(emptyBody.error).toBe("payment_required");
    expect(emptyBody.accepts?.resource).toBe("/v1/paid/mcp/dummy-fixture");
    expect(emptyBody.accepts?.price).toBe("$0.01");
    expect(idpCalls).toBe(0);

    const missingMethod = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1 }),
      }),
      "rid-missing-method",
      deps,
    );
    expect(missingMethod?.status).toBe(402);
    const missingBody = (await missingMethod?.json()) as { error?: string };
    expect(missingBody.error).toBe("payment_required");
    expect(idpCalls).toBe(0);
  });

  it("paid invalid body still returns 400 (body validation retained)", async () => {
    const deps = {
      rows: [enabledRow()],
      store: new InMemorySessionStore(),
      forwarder: mockForwarder(() => new Response("should-not-forward")),
      idpFor: () => mockIdp(),
      paymentGate: createHeaderMockPaymentGate(),
      sessionSigningKey: SIGNING_KEY,
    };

    // PAYMENT-SIGNATURE marks the request paid for early body gating
    // (gate verify is never reached when JSON-RPC parse fails).
    const paidEmpty = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "PAYMENT-SIGNATURE": "test-payment-present",
        },
        body: "",
      }),
      "rid-paid-empty",
      deps,
    );
    expect(paidEmpty?.status).toBe(400);
    const paidEmptyBody = (await paidEmpty?.json()) as { error?: string };
    expect(paidEmptyBody.error).toBe("invalid_json");

    const paidMissingMethod = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "PAYMENT-SIGNATURE": "test-payment-present",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1 }),
      }),
      "rid-paid-missing-method",
      deps,
    );
    expect(paidMissingMethod?.status).toBe(400);
    const paidMissingBody = (await paidMissingMethod?.json()) as {
      error?: string;
    };
    expect(paidMissingBody.error).toBe("missing_jsonrpc_method");
  });

  it("stub payment gate stays 404 after IdP (ambiguous without challenge-only)", async () => {
    const rows = withPaidRouteEnvOverrides(
      [
        enabledRow({
          slug: "btc-insights",
          enabled: false,
          gatewayPath: "/registry/btc-insights/",
          requiredScope: "mcp-servers-restricted/btc-insights",
        }),
      ],
      { enableBtcInsights: true },
    );
    const res = await handlePaidSessionRequest(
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
      "rid-btc-stub",
      {
        rows,
        store: new InMemorySessionStore(),
        forwarder: mockForwarder(() => new Response("ok")),
        idpFor: () => mockIdp(),
        paymentGate: createStubPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );
    expect(res?.status).toBe(404);
  });

  it("blocks free MCP forward when allowFreeForward is false (overlay mint-smoke)", async () => {
    let forwarded = 0;
    const rows = withPaidRouteEnvOverrides(
      [
        enabledRow({
          slug: "btc-insights",
          enabled: false,
          gatewayPath: "/registry/btc-insights/",
          requiredScope: "mcp-servers-restricted/btc-insights",
        }),
      ],
      { enableBtcInsights: true },
    );
    const res = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/btc-insights", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "initialize",
        },
        body: rpc("initialize"),
      }),
      "rid-btc-free-closed",
      {
        rows,
        store: new InMemorySessionStore(),
        forwarder: mockForwarder(() => {
          forwarded += 1;
          return new Response("ok");
        }),
        idpFor: () => mockIdp(),
        paymentGate: createChallengeOnlyPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
        allowFreeForward: false,
      },
    );
    expect(res?.status).toBe(200);
    expect(forwarded).toBe(0);
    expect(res?.headers.get("content-type") ?? "").toContain(
      "application/json",
    );
    const body = (await res?.json()) as {
      jsonrpc?: string;
      result?: { protocolVersion?: string; capabilities?: unknown };
    };
    expect(body.jsonrpc).toBe("2.0");
    expect(body.result?.protocolVersion).toBeTruthy();
    expect(body.result?.capabilities).toEqual({ tools: {} });
    expect(res?.headers.get("mcp-session-id")).toBeNull();
  });

  it("GET on enabled btc-insights is a 402 challenge", async () => {
    const rows = withPaidRouteEnvOverrides(
      [
        enabledRow({
          slug: "btc-insights",
          enabled: false,
          gatewayPath: "/registry/btc-insights/",
          requiredScope: "mcp-servers-restricted/btc-insights",
        }),
      ],
      { enableBtcInsights: true },
    );
    const res = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/btc-insights", {
        method: "GET",
      }),
      "rid-btc-get",
      {
        rows,
        store: new InMemorySessionStore(),
        forwarder: mockForwarder(() => new Response("ok")),
        idpFor: () => mockIdp(),
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );
    expect(res?.status).toBe(402);
    const body = (await res?.json()) as { error?: string };
    expect(body.error).toBe("payment_required");
  });

  it("logs unpaid btc-insights probe method, path, status, and reason", async () => {
    resetUnpaidProbeLogBudgetForTests();
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    try {
      const rows = withPaidRouteEnvOverrides(
        [
          enabledRow({
            slug: "btc-insights",
            enabled: false,
            gatewayPath: "/registry/btc-insights/",
            requiredScope: "mcp-servers-restricted/btc-insights",
          }),
        ],
        { enableBtcInsights: true },
      );
      const deps = {
        rows,
        store: new InMemorySessionStore(),
        forwarder: mockForwarder(() => new Response("ok")),
        idpFor: () => mockIdp(),
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      };
      const response = await handlePaidSessionRequest(
        new Request("https://worker.test/v1/paid/mcp/btc-insights", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: "not_a_real_tool", arguments: {} },
          }),
        }),
        "rid-probe-log",
        deps,
      );
      expect(response?.status).toBe(400);
      const line = info.mock.calls
        .map((call) => String(call[0]))
        .find((entry) => entry.includes("event=unpaid_probe"));
      expect(line).toContain("method=POST");
      expect(line).toContain("path=/v1/paid/mcp/btc-insights");
      expect(line).toContain("status=400");
      expect(line).toContain("reason=tools_call_name_not_allowed");
      expect(line).not.toContain("not_a_real_tool");
    } finally {
      info.mockRestore();
    }
  });

  it("answers unpaid server/discover and logs the RPC method", async () => {
    resetUnpaidProbeLogBudgetForTests();
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    try {
      const rows = withPaidRouteEnvOverrides(
        [
          enabledRow({
            slug: "btc-insights",
            enabled: false,
            gatewayPath: "/registry/btc-insights/",
            requiredScope: "mcp-servers-restricted/btc-insights",
          }),
        ],
        { enableBtcInsights: true },
      );
      const response = await handlePaidSessionRequest(
        new Request("https://worker.test/v1/paid/mcp/btc-insights", {
          method: "POST",
          headers: {
            "content-type": "application/json",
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
              },
            },
          }),
        }),
        "rid-discover",
        {
          rows,
          store: new InMemorySessionStore(),
          forwarder: mockForwarder(() => new Response("forwarded")),
          idpFor: () => mockIdp(),
          paymentGate: createHeaderMockPaymentGate(),
          sessionSigningKey: SIGNING_KEY,
        },
      );
      expect(response?.status).toBe(200);
      expect(response?.headers.get("PAYMENT-REQUIRED")).toBeNull();
      const body = (await response?.json()) as {
        id?: string;
        result?: {
          resultType?: string;
          supportedVersions?: string[];
          capabilities?: { tools?: unknown; resources?: unknown };
          tools?: unknown;
          ttlMs?: number;
          cacheScope?: string;
          _meta?: Record<string, { name?: string }>;
        };
      };
      expect(body.id).toBe("discover-1");
      expect(body.result?.resultType).toBe("complete");
      expect(body.result?.supportedVersions).toContain("2026-07-28");
      expect(body.result?.supportedVersions).toContain("2025-06-18");
      expect(body.result?.capabilities?.tools).toEqual({});
      expect(body.result?.capabilities?.resources).toBeUndefined();
      expect(body.result?.tools).toBeUndefined();
      expect(body.result?.ttlMs).toBe(3_600_000);
      expect(body.result?.cacheScope).toBe("public");
      expect(
        body.result?._meta?.["io.modelcontextprotocol/serverInfo"]?.name,
      ).toBe("terrahash-x402-gateway");
      const line = info.mock.calls
        .map((call) => String(call[0]))
        .find((entry) => entry.includes("event=unpaid_probe"));
      expect(line).toContain("method=POST");
      expect(line).toContain("status=200");
      expect(line).toContain("reason=free_method");
      expect(line).toContain("rpc=server/discover");
      expect(line).not.toContain("protocolVersion");
    } finally {
      info.mockRestore();
      resetUnpaidProbeLogBudgetForTests();
    }
  });

  it("does not answer unpaid server/discover on an agent route", async () => {
    let forwarded = 0;
    let idpCalls = 0;
    const rows = [
      enabledRow({
        kind: "agent",
        requiredScope: "agents-restricted/dummy-fixture",
        gatewayPath: "/agents/dummy-fixture",
      }),
    ];
    const discover = () =>
      new Request("https://worker.test/v1/paid/agent/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "server/discover",
          "MCP-Protocol-Version": "2026-07-28",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: "discover-agent",
          method: "server/discover",
        }),
      });
    const idp = new KeycloakClientCredentials({
      tokenUrl: "http://127.0.0.1:9/token",
      kind: "agent",
      scope: "agents-restricted/dummy-fixture",
      clientSecret: "dummy",
      fetchImpl: async () => {
        idpCalls += 1;
        return new Response(
          JSON.stringify({ access_token: "kc-token", expires_in: 300 }),
          { status: 200 },
        );
      },
    });
    for (const allowFreeForward of [false, undefined] as const) {
      const response = await handlePaidSessionRequest(
        discover(),
        "rid-discover-agent",
        {
          rows,
          store: new InMemorySessionStore(),
          forwarder: mockForwarder(() => {
            forwarded += 1;
            return new Response("forwarded");
          }),
          idpFor: () => idp,
          paymentGate: createHeaderMockPaymentGate(),
          sessionSigningKey: SIGNING_KEY,
          ...(allowFreeForward === undefined ? {} : { allowFreeForward }),
        },
      );
      expect(response?.status).toBe(402);
      const body = (await response?.json()) as {
        error?: string;
        result?: { resultType?: string };
      };
      expect(body.error).toBe("payment_required");
      expect(body.result?.resultType).toBeUndefined();
    }
    expect(forwarded).toBe(0);
    expect(idpCalls).toBe(0);
  });

  it("does not advertise Bitcoin discovery on other MCP routes", async () => {
    let forwarded = 0;
    const discover = (path: string) =>
      new Request(`https://worker.test${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "server/discover",
          "MCP-Protocol-Version": "2026-07-28",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: "discover-other",
          method: "server/discover",
        }),
      });
    const row = enabledRow({
      slug: "dummy-fixture",
      kind: "mcp",
      gatewayPath: "/dummy-fixture",
      requiredScope: "mcp-servers-restricted/dummy-fixture",
      allowedTools: ["fixture_tool"],
    });
    const forwardedResponse = await handlePaidSessionRequest(
      discover("/v1/paid/mcp/dummy-fixture"),
      "rid-discover-forward",
      {
        rows: [row],
        store: new InMemorySessionStore(),
        forwarder: mockForwarder(() => {
          forwarded += 1;
          return new Response('{"ok":true}', {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }),
        idpFor: () => mockIdp(),
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );
    expect(forwarded).toBe(1);
    expect(forwardedResponse?.status).toBe(200);
    const forwardedBody = (await forwardedResponse?.json()) as {
      result?: { instructions?: string; supportedVersions?: string[] };
    };
    expect(forwardedBody.result?.supportedVersions).toBeUndefined();
    expect(JSON.stringify(forwardedBody)).not.toContain("Bitcoin");

    const local = await handlePaidSessionRequest(
      discover("/v1/paid/mcp/dummy-fixture"),
      "rid-discover-overlay",
      {
        rows: [row],
        store: new InMemorySessionStore(),
        forwarder: mockForwarder(() => {
          forwarded += 1;
          return new Response("forwarded");
        }),
        idpFor: () => mockIdp(),
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
        allowFreeForward: false,
      },
    );
    expect(forwarded).toBe(1);
    expect(local?.status).toBe(200);
    const localBody = (await local?.json()) as {
      result?: {
        instructions?: string;
        supportedVersions?: string[];
      };
    };
    expect(localBody.result?.supportedVersions).toEqual(["2025-06-18"]);
    expect(localBody.result?.instructions ?? "").not.toContain("Bitcoin");
  });

  it("logs an unpaid unknown MCP method on the 402", async () => {
    resetUnpaidProbeLogBudgetForTests();
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    try {
      const rows = withPaidRouteEnvOverrides(
        [
          enabledRow({
            slug: "btc-insights",
            enabled: false,
            gatewayPath: "/registry/btc-insights/",
            requiredScope: "mcp-servers-restricted/btc-insights",
          }),
        ],
        { enableBtcInsights: true },
      );
      const response = await handlePaidSessionRequest(
        new Request("https://worker.test/v1/paid/mcp/btc-insights", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "Mcp-Method": "prompts/list",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 4,
            method: "prompts/list",
          }),
        }),
        "rid-unknown-rpc",
        {
          rows,
          store: new InMemorySessionStore(),
          forwarder: mockForwarder(() => new Response("forwarded")),
          idpFor: () => mockIdp(),
          paymentGate: createHeaderMockPaymentGate(),
          sessionSigningKey: SIGNING_KEY,
        },
      );
      expect(response?.status).toBe(402);
      const body = (await response?.json()) as { error?: string };
      expect(body.error).toBe("payment_required");
      const line = info.mock.calls
        .map((call) => String(call[0]))
        .find((entry) => entry.includes("event=unpaid_probe"));
      expect(line).toContain("status=402");
      expect(line).toContain("reason=session_continuing");
      expect(line).toContain("rpc=prompts/list");
    } finally {
      info.mockRestore();
      resetUnpaidProbeLogBudgetForTests();
    }
  });

  it("caps unpaid 402 probe logs per isolate", async () => {
    resetUnpaidProbeLogBudgetForTests();
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    try {
      const rows = withPaidRouteEnvOverrides(
        [
          enabledRow({
            slug: "btc-insights",
            enabled: false,
            gatewayPath: "/registry/btc-insights/",
            requiredScope: "mcp-servers-restricted/btc-insights",
          }),
        ],
        { enableBtcInsights: true },
      );
      const deps = {
        rows,
        store: new InMemorySessionStore(),
        forwarder: mockForwarder(() => new Response("ok")),
        idpFor: () => mockIdp(),
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      };
      for (let i = 0; i < 6; i += 1) {
        const response = await handlePaidSessionRequest(
          new Request("https://worker.test/v1/paid/mcp/btc-insights", {
            method: "GET",
          }),
          `rid-probe-cap-${i}`,
          deps,
        );
        expect(response?.status).toBe(402);
      }
      const lines = info.mock.calls
        .map((call) => String(call[0]))
        .filter((entry) => entry.includes("event=unpaid_probe"));
      expect(lines).toHaveLength(4);
      expect(lines[0]).toContain("status=402");
    } finally {
      info.mockRestore();
      resetUnpaidProbeLogBudgetForTests();
    }
  });

  it("returns 402 when unpaid session-opening", async () => {
    const res = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
        },
        body: rpc("tools/call"),
      }),
      "rid-3",
      {
        rows: [enabledRow()],
        store: new InMemorySessionStore(),
        forwarder: mockForwarder(() => new Response("ok")),
        idpFor: () => mockIdp(),
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );
    expect(res?.status).toBe(402);
  });

  it("settles per-call mock payment, rejects same digest, ignores session token", async () => {
    resetOpeningHopInflightForTests();
    const store = new InMemorySessionStore();
    let sawAuth: string | null = null;
    let forwardCount = 0;

    // Use a forwarder that receives the request after strip — RegistryGateway does strip.
    // Here we simulate strip in the mock by reading ctx instead.
    const registryish = mockForwarder(async (ctx) => {
      forwardCount += 1;
      const c = ctx as { idpAccessToken: string };
      sawAuth = `Bearer ${c.idpAccessToken}`;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    const deps = {
      rows: [enabledRow()],
      store,
      forwarder: registryish,
      idpFor: () => mockIdp("kc-abc"),
      paymentGate: createHeaderMockPaymentGate(),
      sessionSigningKey: SIGNING_KEY,
    };

    const open = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          "X-Mock-Payment":
            "eip155:84532:0xabc|tx:0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb|idem-1",
        },
        body: rpc("tools/call"),
      }),
      "rid-4",
      deps,
    );
    expect(open?.status).toBe(200);
    expect(open?.headers.get(SESSION_TOKEN_HEADER)).toBeNull();
    expect(open?.headers.get("PAYMENT-RESPONSE")).toBeTruthy();
    expect(sawAuth).toBe("Bearer kc-abc");
    expect(forwardCount).toBe(1);

    const replay = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          "X-Mock-Payment":
            "eip155:84532:0xabc|tx:0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb|idem-1",
        },
        body: rpc("tools/call"),
      }),
      "rid-5",
      deps,
    );
    expect(replay?.status).toBe(402);
    const replayBody = (await replay?.json()) as { reason?: string };
    expect(replayBody.reason).toBe("payment_already_used");
    expect(replay?.headers.get(SESSION_TOKEN_HEADER)).toBeNull();
    expect(forwardCount).toBe(1);

    const tokenOnly = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          [SESSION_TOKEN_HEADER]: "ignored-session-token",
        },
        body: rpc("tools/call"),
      }),
      "rid-6",
      deps,
    );
    expect(tokenOnly?.status).toBe(402);
    expect(forwardCount).toBe(1);

    const fresh = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          "X-Mock-Payment":
            "eip155:84532:0xabc|tx:0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb|idem-2",
        },
        body: rpc("tools/call"),
      }),
      "rid-6b",
      deps,
    );
    expect(fresh?.status).toBe(200);
    expect(fresh?.headers.get(SESSION_TOKEN_HEADER)).toBeNull();
    expect(fresh?.headers.get("PAYMENT-RESPONSE")).toBeTruthy();
    expect(forwardCount).toBe(2);
  });

  it("rejects forged payment header, batch, stream, method mismatch", async () => {
    const deps = {
      rows: [enabledRow()],
      store: new InMemorySessionStore(),
      forwarder: mockForwarder(() => new Response("ok")),
      idpFor: () => mockIdp(),
      paymentGate: createHeaderMockPaymentGate(),
      sessionSigningKey: SIGNING_KEY,
    };

    const forged = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          [SIGNED_PAYMENT_HEADER]: "forged",
        },
        body: rpc("tools/call"),
      }),
      "rid-7",
      deps,
    );
    expect(forged?.status).toBe(400);

    // Unpaid invalid JSON-RPC (batch) challenges 402 before body errors.
    const batch = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify([{ jsonrpc: "2.0", method: "ping", id: 1 }]),
      }),
      "rid-8",
      deps,
    );
    expect(batch?.status).toBe(402);
    const batchBody = (await batch?.json()) as { error?: string };
    expect(batchBody.error).toBe("payment_required");

    const stream = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "text/event-stream",
        },
        body: rpc("ping"),
      }),
      "rid-9",
      deps,
    );
    expect(stream?.status).toBe(406);
    const streamBody = (await stream?.json()) as { error?: string };
    expect(streamBody.error).toBe("not_acceptable");

    const mismatch = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "ping",
        },
        body: rpc("tools/call"),
      }),
      "rid-10",
      deps,
    );
    expect(mismatch?.status).toBe(400);
  });

  it("allows free methods without payment; cancels on Keycloak failure", async () => {
    const free = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "initialize",
        },
        body: rpc("initialize"),
      }),
      "rid-11",
      {
        rows: [enabledRow()],
        store: new InMemorySessionStore(),
        forwarder: mockForwarder(
          () =>
            new Response("{}", {
              status: 200,
              headers: {
                "set-cookie": "CF_Authorization=x",
                "access-control-allow-origin": "*",
              },
            }),
        ),
        idpFor: () => mockIdp(),
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );
    expect(free?.status).toBe(200);
    expect(free?.headers.get("set-cookie")).toBeNull();
    expect(free?.headers.get("access-control-allow-origin")).toBeNull();

    const agentTask = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/agent/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tasks/get",
        },
        body: rpc("tasks/get"),
      }),
      "rid-11b",
      {
        rows: [
          enabledRow({
            kind: "agent",
            requiredScope: "agents-restricted/dummy-fixture",
            gatewayPath: "/agents/dummy-fixture",
          }),
        ],
        store: new InMemorySessionStore(),
        forwarder: mockForwarder(() => new Response("ok")),
        idpFor: () => mockIdp(),
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );
    // Unpaid A2A task poll must not use the shared machine token alone.
    expect(agentTask?.status).toBe(402);

    // Paying on session_continuing must not open a new grant either.
    const paidContinuing = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/agent/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tasks/get",
          "X-Mock-Payment":
            "eip155:84532:0xabc|tx:ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff|idem-cont",
        },
        body: rpc("tasks/get"),
      }),
      "rid-11c",
      {
        rows: [
          enabledRow({
            kind: "agent",
            requiredScope: "agents-restricted/dummy-fixture",
            gatewayPath: "/agents/dummy-fixture",
          }),
        ],
        store: new InMemorySessionStore(),
        forwarder: mockForwarder(() => new Response("ok")),
        idpFor: () => mockIdp(),
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );
    expect(paidContinuing?.status).toBe(402);

    const cancelNotify = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "notifications/cancelled",
        },
        body: rpc("notifications/cancelled"),
      }),
      "rid-11d",
      {
        rows: [enabledRow()],
        store: new InMemorySessionStore(),
        forwarder: mockForwarder(() => new Response("ok")),
        idpFor: () => mockIdp(),
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );
    expect(cancelNotify?.status).toBe(402);

    const idpFail = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          "X-Mock-Payment":
            "eip155:84532:0xabc|tx:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc|idem-2",
        },
        body: rpc("tools/call"),
      }),
      "rid-12",
      {
        rows: [enabledRow()],
        store: new InMemorySessionStore(),
        forwarder: mockForwarder(() => new Response("ok")),
        idpFor: () =>
          new KeycloakClientCredentials({
            tokenUrl: "http://127.0.0.1:9/token",
            kind: "mcp",
            scope: "mcp-servers-restricted/dummy-fixture",
            fetchImpl: async () => new Response("no", { status: 500 }),
          }),
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );
    expect(idpFail?.status).toBe(503);
  });

  it("keeps paid response when entitlement report fails after MCP delivery", async () => {
    resetOpeningHopInflightForTests();
    const store = new InMemorySessionStore();
    const warns: string[] = [];
    const originalWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      warns.push(args.map(String).join(" "));
    };
    let res: Response | null | undefined;
    try {
      res = await handlePaidSessionRequest(
        new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "Mcp-Method": "tools/call",
            "X-Mock-Payment":
              "eip155:84532:0xabc|tx:0xdddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd|idem-3",
          },
          body: rpc("tools/call"),
        }),
        "rid-13",
        {
          rows: [enabledRow()],
          store,
          forwarder: mockForwarder(() => new Response("ok")),
          idpFor: () => mockIdp(),
          paymentGate: createHeaderMockPaymentGate(),
          sessionSigningKey: SIGNING_KEY,
          onGrantCreated: async () => ({
            ok: false,
            reason: "entitlement_intake_http_503",
          }),
        },
      );
    } finally {
      console.warn = originalWarn;
    }
    // Q5: MCP already delivered under verify→registry→settle — still return body.
    expect(res?.status).toBe(200);
    expect(res?.headers.get(SESSION_TOKEN_HEADER)).toBeNull();
    expect(res?.headers.get("PAYMENT-RESPONSE")).toBeTruthy();
    expect(
      warns.some(
        (line) =>
          line.includes("event=entitlement_report_fail") &&
          line.includes("request_id=rid-13") &&
          line.includes("reason=entitlement_intake_http_503"),
      ),
    ).toBe(true);
  });

  it("logs entitlement_report_fail without issuing a session token", async () => {
    resetOpeningHopInflightForTests();
    const store = createInMemoryDurableSessionStore();
    const warns: string[] = [];
    const originalWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      warns.push(args.map(String).join(" "));
    };
    try {
      const res = await handlePaidSessionRequest(
        new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "Mcp-Method": "tools/call",
            "X-Mock-Payment":
              "eip155:84532:0xabc|tx:0xffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff|idem-durable-fail",
          },
          body: rpc("tools/call"),
        }),
        "rid-durable-fail",
        {
          rows: [enabledRow()],
          store,
          forwarder: mockForwarder(() => new Response("ok")),
          idpFor: () => mockIdp(),
          paymentGate: createHeaderMockPaymentGate(),
          sessionSigningKey: SIGNING_KEY,
          onGrantCreated: async () => ({
            ok: false,
            reason: "transport_error",
          }),
        },
      );
      expect(res?.status).toBe(200);
      expect(res?.headers.get(SESSION_TOKEN_HEADER)).toBeNull();
      expect(res?.headers.get("PAYMENT-RESPONSE")).toBeTruthy();
    } finally {
      console.warn = originalWarn;
    }
    expect(
      warns.some(
        (line) =>
          line.includes("event=entitlement_report_fail") &&
          line.includes("request_id=rid-durable-fail") &&
          line.includes("reason=transport_error"),
      ),
    ).toBe(true);
  });

  it("token-only and same-digest are 402; new payment settles again", async () => {
    resetOpeningHopInflightForTests();
    const store = new InMemorySessionStore();
    let forwards = 0;
    const deps = {
      rows: [enabledRow({ sessionCallCap: 1, sessionRateLimit: 10 })],
      store,
      forwarder: mockForwarder(() => {
        forwards += 1;
        return new Response("{}", { status: 200 });
      }),
      idpFor: () => mockIdp(),
      paymentGate: createHeaderMockPaymentGate(),
      sessionSigningKey: SIGNING_KEY,
    };
    const open = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          "X-Mock-Payment":
            "eip155:84532:0xabc|tx:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee|idem-4",
        },
        body: rpc("tools/call"),
      }),
      "rid-14",
      deps,
    );
    expect(open?.status).toBe(200);
    expect(open?.headers.get(SESSION_TOKEN_HEADER)).toBeNull();
    expect(forwards).toBe(1);

    const tokenOnly = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          [SESSION_TOKEN_HEADER]: "ignored-token",
        },
        body: rpc("tools/call"),
      }),
      "rid-15",
      deps,
    );
    expect(tokenOnly?.status).toBe(402);
    expect(forwards).toBe(1);

    const sameDigest = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          "X-Mock-Payment":
            "eip155:84532:0xabc|tx:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee|idem-4",
        },
        body: rpc("tools/call"),
      }),
      "rid-15b",
      deps,
    );
    expect(sameDigest?.status).toBe(402);
    const sameBody = (await sameDigest!.json()) as { reason?: string };
    expect(sameBody.reason).toBe("payment_already_used");
    expect(forwards).toBe(1);

    const fresh = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          "X-Mock-Payment":
            "eip155:84532:0xabc|tx:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee|idem-4b",
        },
        body: rpc("tools/call"),
      }),
      "rid-16",
      deps,
    );
    expect(fresh?.status).toBe(200);
    expect(fresh?.headers.get(SESSION_TOKEN_HEADER)).toBeNull();
    expect(forwards).toBe(2);
  });

  it("same paydigest stays payment_already_used (no remint path)", async () => {
    resetOpeningHopInflightForTests();
    const store = new InMemorySessionStore();
    const deps = {
      rows: [enabledRow()],
      store,
      forwarder: mockForwarder(() => new Response("{}", { status: 200 })),
      idpFor: () => mockIdp(),
      paymentGate: createHeaderMockPaymentGate(),
      sessionSigningKey: SIGNING_KEY,
    };
    const open = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          "X-Mock-Payment":
            "eip155:84532:0xabc|tx:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc|idem-revoke",
        },
        body: rpc("tools/call"),
      }),
      "rid-revoke-open",
      deps,
    );
    expect(open?.status).toBe(200);
    expect(open?.headers.get(SESSION_TOKEN_HEADER)).toBeNull();

    const replay = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          "X-Mock-Payment":
            "eip155:84532:0xabc|tx:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc|idem-revoke",
        },
        body: rpc("tools/call"),
      }),
      "rid-revoke-remint",
      deps,
    );
    expect(replay?.status).toBe(402);
    const remintBody = (await replay!.json()) as { reason?: string };
    expect(remintBody.reason).toBe("payment_already_used");
  });

  it("scopes consumed paydigest to kind+slug (no cross-product reuse)", async () => {
    resetOpeningHopInflightForTests();
    const store = new InMemorySessionStore();
    const mcpRow = enabledRow({ slug: "dummy-fixture", kind: "mcp" });
    const agentRow = enabledRow({
      slug: "dummy-fixture",
      kind: "agent",
      requiredScope: "agents-restricted/dummy-fixture",
      gatewayPath: "/agents/dummy-fixture",
    });
    const payment =
      "eip155:84532:0xabc|tx:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa|idem-cross";
    let forwards = 0;

    const openMcp = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          "X-Mock-Payment": payment,
        },
        body: rpc("tools/call"),
      }),
      "rid-idem-mcp",
      {
        rows: [mcpRow, agentRow],
        store,
        forwarder: mockForwarder(() => {
          forwards += 1;
          return new Response("{}", { status: 200 });
        }),
        idpFor: () => mockIdp(),
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );
    expect(openMcp?.status).toBe(200);
    expect(openMcp?.headers.get(SESSION_TOKEN_HEADER)).toBeNull();

    const openAgent = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/agent/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          "X-Mock-Payment": payment,
        },
        body: rpc("tools/call"),
      }),
      "rid-idem-agent",
      {
        rows: [mcpRow, agentRow],
        store,
        forwarder: mockForwarder(() => {
          forwards += 1;
          return new Response("{}", { status: 200 });
        }),
        idpFor: () => mockIdp(),
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );
    expect(openAgent?.status).toBe(200);
    expect(openAgent?.headers.get(SESSION_TOKEN_HEADER)).toBeNull();
    expect(forwards).toBe(2);
  });

  it("probes Keycloak before payment so IdP failure never charges", async () => {
    let paymentCalls = 0;
    const gate = {
      async verifyOpeningPayment() {
        paymentCalls += 1;
        return {
          payer: "eip155:84532:0xabc",
          verifyPayer: "eip155:84532:0xabc",
          idempotencyKey: "idem-before-pay",
          paymentPayload: {},
          matched: {},
          cacheKey: "idem-before-pay",
        };
      },
      async settleVerifiedPayment() {
        paymentCalls += 1;
        return {
          payer: "eip155:84532:0xabc",
          settleRef:
            "tx:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          idempotencyKey: "idem-before-pay",
        };
      },
      async requirePayment() {
        paymentCalls += 1;
        return {
          payer: "eip155:84532:0xabc",
          settleRef:
            "tx:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          idempotencyKey: "idem-before-pay",
        };
      },
    };
    const res = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
        },
        body: rpc("tools/call"),
      }),
      "rid-idp-first",
      {
        rows: [enabledRow()],
        store: new InMemorySessionStore(),
        forwarder: mockForwarder(() => new Response("ok")),
        idpFor: () =>
          new KeycloakClientCredentials({
            tokenUrl: "http://127.0.0.1:9/token",
            kind: "mcp",
            scope: "mcp-servers-restricted/dummy-fixture",
            fetchImpl: async () => new Response("no", { status: 500 }),
          }),
        paymentGate: gate,
        sessionSigningKey: SIGNING_KEY,
      },
    );
    expect(res?.status).toBe(503);
    expect(paymentCalls).toBe(0);
  });

  it("does not settle or issue session when opening registry hop fails", async () => {
    const res = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          "X-Mock-Payment":
            "eip155:84532:0xabc|tx:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc|idem-502",
        },
        body: rpc("tools/call"),
      }),
      "rid-502",
      {
        rows: [enabledRow()],
        store: new InMemorySessionStore(),
        forwarder: mockForwarder(
          () => new Response("upstream down", { status: 503 }),
        ),
        idpFor: () => mockIdp(),
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );
    expect(res?.status).toBe(502);
    expect(res?.headers.get(SESSION_TOKEN_HEADER)).toBeNull();
    const body = (await res?.json()) as {
      error?: string;
      session_issued?: boolean;
      upstream_status?: number;
    };
    expect(body.error).toBe("upstream_error");
    expect(body.session_issued).toBeUndefined();
    expect(body.upstream_status).toBeUndefined();
  });

  it("returns settle failure Response instead of unpaid upstream body", async () => {
    resetIdpRemintRateWindowForTests();
    const store = new InMemorySessionStore();
    const settleFail = new Response(
      JSON.stringify({
        error: "payment_settle_failed",
        reason: "facilitator_unavailable",
      }),
      {
        status: 502,
        headers: { "content-type": "application/json; charset=utf-8" },
      },
    );
    const gate = {
      async verifyOpeningPayment() {
        return {
          payer: "eip155:84532:0xabc",
          verifyPayer: "eip155:84532:0xabc",
          idempotencyKey: "idem-settle-fail",
          paymentPayload: {},
          matched: {},
          cacheKey: "idem-settle-fail",
        };
      },
      async settleVerifiedPayment() {
        return settleFail;
      },
      async requirePayment() {
        return settleFail;
      },
    };
    const res = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          "X-Mock-Payment":
            "eip155:84532:0xabc|tx:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa|idem-settle-fail",
        },
        body: rpc("tools/call"),
      }),
      "rid-settle-fail",
      {
        rows: [enabledRow()],
        store,
        forwarder: mockForwarder(
          () =>
            new Response(
              JSON.stringify({
                jsonrpc: "2.0",
                id: 1,
                result: { should_not_leak: true },
              }),
              {
                status: 200,
                headers: { "content-type": "application/json" },
              },
            ),
        ),
        idpFor: () => mockIdp(),
        paymentGate: gate,
        sessionSigningKey: SIGNING_KEY,
      },
    );
    expect(res?.status).toBe(502);
    expect(res?.headers.get(SESSION_TOKEN_HEADER)).toBeNull();
    const body = (await res!.json()) as {
      error?: string;
      result?: { should_not_leak?: boolean };
    };
    expect(body.error).toBe("payment_settle_failed");
    expect(body.result?.should_not_leak).toBeUndefined();
    const grant = await store.getByIdempotency(
      "idem-settle-fail",
      "eip155:84532:0xabc",
      "mcp",
      "dummy-fixture",
      "$0.01",
    );
    expect(grant).toBeNull();
  });

  it("coalesces concurrent opening hops for the same paydigest", async () => {
    resetIdpRemintRateWindowForTests();
    resetOpeningHopInflightForTests();
    const store = new InMemorySessionStore();
    let forwardCount = 0;
    let releaseForward!: () => void;
    const holdForward = new Promise<void>((resolve) => {
      releaseForward = resolve;
    });
    let enteredForward!: () => void;
    const sawForward = new Promise<void>((resolve) => {
      enteredForward = resolve;
    });
    const forwarder = mockForwarder(async () => {
      forwardCount += 1;
      enteredForward();
      await holdForward;
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: { hop: "leader-only" },
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      );
    });
    const payment =
      "eip155:84532:0xabc|tx:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd|idem-hop-coalesce";
    const deps = {
      rows: [enabledRow({ sessionCallCap: 1, sessionRateLimit: 100 })],
      store,
      forwarder,
      idpFor: () => mockIdp(),
      paymentGate: createHeaderMockPaymentGate(),
      sessionSigningKey: SIGNING_KEY,
    };
    const open = (requestId: string) =>
      handlePaidSessionRequest(
        new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "Mcp-Method": "tools/call",
            "X-Mock-Payment": payment,
          },
          body: rpc("tools/call"),
        }),
        requestId,
        deps,
      );

    const first = open("rid-hop-a");
    await sawForward;
    const second = open("rid-hop-b");
    // Yield so the waiter can attach to inflightOpeningHopsByKey.
    await new Promise((r) => setTimeout(r, 10));
    // Only the leader runs the pre-grant registry hop while waiters await.
    expect(forwardCount).toBe(1);
    releaseForward();
    const responses = await Promise.all([first, second]);
    const bodies = await Promise.all(
      responses.map(async (res) => ({
        status: res!.status,
        body: (await res!.json()) as Record<string, unknown>,
        session: res!.headers.get(SESSION_TOKEN_HEADER),
      })),
    );
    const delivered = bodies.filter(
      (entry) =>
        entry.status === 200 &&
        (entry.body.result as { hop?: string } | undefined)?.hop ===
          "leader-only",
    );
    expect(delivered).toHaveLength(1);
    // Waiter gets payment_already_used after settle (not a second MCP body).
    const rejected = bodies.filter((entry) => entry.status !== 200);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.body.result).toBeUndefined();
    expect((rejected[0]?.body as { reason?: string }).reason).toBe(
      "payment_already_used",
    );
    expect(forwardCount).toBe(1);
  });

  it("holds opening coalesce through slow settle so a late peer cannot re-hop", async () => {
    resetIdpRemintRateWindowForTests();
    resetOpeningHopInflightForTests();
    let releaseSettle!: () => void;
    const holdSettle = new Promise<void>((resolve) => {
      releaseSettle = resolve;
    });
    let enteredSettle!: () => void;
    const sawSettle = new Promise<void>((resolve) => {
      enteredSettle = resolve;
    });
    let forwardCount = 0;
    const forwarder = mockForwarder(() => {
      forwardCount += 1;
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: { hop: "single" },
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      );
    });
    const payment =
      "eip155:84532:0xabc|tx:0xffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff|idem-hold-settle";
    const cacheKey = settleCacheKey({
      digest: "idem-hold-settle",
      kind: "mcp",
      slug: "dummy-fixture",
      price: "$0.01",
      network: "eip155:84532",
    });
    const baseGate = createHeaderMockPaymentGate();
    const gate: SessionPaymentGate = {
      verifyOpeningPayment: (input) => baseGate.verifyOpeningPayment(input),
      async settleVerifiedPayment(input) {
        enteredSettle();
        await holdSettle;
        return baseGate.settleVerifiedPayment(input);
      },
      requirePayment: (input) => baseGate.requirePayment(input),
    };
    const deps = {
      rows: [enabledRow({ sessionCallCap: 1, sessionRateLimit: 100 })],
      store: new InMemorySessionStore(),
      forwarder,
      idpFor: () => mockIdp(),
      paymentGate: gate,
      sessionSigningKey: SIGNING_KEY,
    };
    const open = (requestId: string) =>
      handlePaidSessionRequest(
        new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "Mcp-Method": "tools/call",
            "X-Mock-Payment": payment,
          },
          body: rpc("tools/call"),
        }),
        requestId,
        deps,
      );

    const first = open("rid-hold-a");
    await sawSettle;
    expect(openingHopInflightHasForTests(cacheKey)).toBe(true);
    expect(forwardCount).toBe(1);

    const second = open("rid-hold-b");
    await new Promise((r) => setTimeout(r, 15));
    expect(openingHopInflightHasForTests(cacheKey)).toBe(true);
    expect(forwardCount).toBe(1);

    releaseSettle();
    const responses = await Promise.all([first, second]);
    expect(forwardCount).toBe(1);
    expect(openingHopInflightHasForTests(cacheKey)).toBe(false);
    const statuses = responses.map((res) => res!.status).sort();
    expect(statuses).toEqual([200, 402]);
    const winner = responses.find((res) => res!.status === 200)!;
    expect(winner.headers.get(SESSION_TOKEN_HEADER)).toBeNull();
    expect(winner.headers.get("PAYMENT-RESPONSE")).toBeTruthy();
    const loser = responses.find((res) => res!.status === 402)!;
    const loserBody = (await loser.json()) as { reason?: string };
    expect(loserBody.reason).toBe("payment_already_used");
  });

  it("ledger throw on paid open fail-closes 503; free methods still work", async () => {
    resetOpeningHopInflightForTests();
    const boomStore: SessionStore = {
      getByJti: async () => {
        throw new Error("ledger boom");
      },
      getByIdempotency: async () => {
        throw new Error("ledger boom");
      },
      put: async () => {
        throw new Error("ledger boom");
      },
      increment: async () => {
        throw new Error("ledger boom");
      },
      release: async () => {
        throw new Error("ledger boom");
      },
      clearReservation: async () => {
        throw new Error("ledger boom");
      },
      revoke: async () => {
        throw new Error("ledger boom");
      },
    };
    const paid = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          "X-Mock-Payment":
            "eip155:84532:0xabc|tx:0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee|idem-ledger-ignore",
        },
        body: rpc("tools/call"),
      }),
      "rid-ledger-ignore",
      {
        rows: [enabledRow()],
        store: boomStore,
        forwarder: mockForwarder(() => new Response("ok")),
        idpFor: () => mockIdp(),
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );
    expect(paid?.status).toBe(503);
    const paidBody = (await paid?.json()) as { error?: string };
    expect(paidBody.error).toBe("session_store_unavailable");
    expect(paid?.headers.get(SESSION_TOKEN_HEADER)).toBeNull();
    expect(paid?.headers.get("PAYMENT-RESPONSE")).toBeNull();

    const free = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "initialize",
        },
        body: rpc("initialize"),
      }),
      "rid-ledger-free",
      {
        rows: [enabledRow()],
        store: boomStore,
        forwarder: mockForwarder(() => new Response("{}", { status: 200 })),
        idpFor: () => mockIdp(),
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );
    expect(free?.status).toBe(200);
  });

  it("concurrent same-digest waiters get payment_already_used after settle", async () => {
    resetIdpRemintRateWindowForTests();
    resetOpeningHopInflightForTests();
    let releaseForward!: () => void;
    const holdForward = new Promise<void>((resolve) => {
      releaseForward = resolve;
    });
    let enteredForward!: () => void;
    const sawForward = new Promise<void>((resolve) => {
      enteredForward = resolve;
    });
    let forwardCount = 0;
    const forwarder = mockForwarder(async () => {
      forwardCount += 1;
      enteredForward();
      await holdForward;
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id: 1, result: { hop: "one" } }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
    const payment =
      "eip155:84532:0xabc|tx:1111111111111111111111111111111111111111111111111111111111111111|idem-waiter-used";
    const deps = {
      rows: [enabledRow()],
      store: new InMemorySessionStore(),
      forwarder,
      idpFor: () => mockIdp(),
      paymentGate: createHeaderMockPaymentGate(),
      sessionSigningKey: SIGNING_KEY,
    };
    const open = (requestId: string) =>
      handlePaidSessionRequest(
        new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "Mcp-Method": "tools/call",
            "X-Mock-Payment": payment,
          },
          body: rpc("tools/call"),
        }),
        requestId,
        deps,
      );
    const first = open("rid-w-a");
    await sawForward;
    const second = open("rid-w-b");
    await new Promise((r) => setTimeout(r, 10));
    expect(forwardCount).toBe(1);
    releaseForward();
    const responses = await Promise.all([first, second]);
    expect(forwardCount).toBe(1);
    const statuses = responses.map((r) => r!.status).sort();
    expect(statuses).toEqual([200, 402]);
  });

  it("releases remint global stamp when pre-settle registry hop fails after remint fallback", async () => {
    resetIdpRemintRateWindowForTests();
    const store = new InMemorySessionStore();
    let networkOkLeft = 1;
    const idp = new KeycloakClientCredentials({
      tokenUrl: "http://127.0.0.1:9/token",
      kind: "mcp",
      scope: "mcp-servers-restricted/dummy-fixture",
      clientSecret: "dummy",
      fetchImpl: async () => {
        if (networkOkLeft > 0) {
          networkOkLeft -= 1;
          return new Response(
            JSON.stringify({ access_token: "kc-probe", expires_in: 300 }),
            { status: 200 },
          );
        }
        return new Response("down", { status: 500 });
      },
    });
    const res = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          "X-Mock-Payment":
            "eip155:84532:0xabc|tx:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb|idem-remint-release",
        },
        body: rpc("tools/call"),
      }),
      "rid-remint-release",
      {
        rows: [enabledRow({ sessionRateLimit: 10 })],
        store,
        forwarder: mockForwarder(
          () => new Response("forbidden", { status: 403 }),
        ),
        idpFor: () => idp,
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );
    expect(res?.status).toBe(424);
    expect(res?.headers.get(SESSION_TOKEN_HEADER)).toBeNull();
    // Uncharged failure must not hold the isolate-wide remint cap.
    expect(idpRemintGlobalCountForTests()).toBe(0);
  });

  it("falls back to cached probe token when forceRefresh fails (AppSec L1)", async () => {
    resetOpeningHopInflightForTests();
    let tokenHits = 0;
    let forwardedToken = "";
    const store = new InMemorySessionStore();
    const res = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          "X-Mock-Payment":
            "eip155:84532:0xabc|tx:0xdddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd|idem-refresh-fallback",
        },
        body: rpc("tools/call"),
      }),
      "rid-refresh-fallback",
      {
        rows: [enabledRow()],
        store,
        forwarder: mockForwarder((ctx) => {
          forwardedToken =
            (ctx as { idpAccessToken?: string }).idpAccessToken ?? "";
          return new Response("ok");
        }),
        idpFor: () =>
          new KeycloakClientCredentials({
            tokenUrl: "http://127.0.0.1:9/token",
            kind: "mcp",
            scope: "mcp-servers-restricted/dummy-fixture",
            clientSecret: "dummy",
            fetchImpl: async () => {
              tokenHits += 1;
              if (tokenHits === 1) {
                return new Response(
                  JSON.stringify({
                    access_token: "kc-probe-cached",
                    expires_in: 300,
                  }),
                  { status: 200 },
                );
              }
              return new Response("no", { status: 500 });
            },
          }),
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );
    expect(res?.status).toBe(200);
    expect(forwardedToken).toBe("kc-probe-cached");
    expect(tokenHits).toBe(2);
    expect(res?.headers.get(SESSION_TOKEN_HEADER)).toBeNull();
    expect(res?.headers.get("PAYMENT-RESPONSE")).toBeTruthy();
  });

  it("reuses probe token when forceRefresh fails (Copilot #87 / AppSec L1)", async () => {
    resetOpeningHopInflightForTests();
    let tokenHits = 0;
    let forwardedToken = "";
    const idp = new KeycloakClientCredentials({
      tokenUrl: "http://127.0.0.1:9/token",
      kind: "mcp",
      scope: "mcp-servers-restricted/dummy-fixture",
      clientSecret: "dummy",
      fetchImpl: async () => {
        tokenHits += 1;
        if (tokenHits === 1) {
          return new Response(
            JSON.stringify({
              access_token: "kc-probe-ephemeral",
              expires_in: 300,
            }),
            { status: 200 },
          );
        }
        return new Response("no", { status: 500 });
      },
    });
    const orig = idp.getAccessToken.bind(idp);
    idp.getAccessToken = async (scope, options) => {
      const result = await orig(scope, options);
      if (result.ok && options?.forceRefresh !== true) {
        idp.clearCache();
      }
      return result;
    };

    const res = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          "X-Mock-Payment":
            "eip155:84532:0xabc|tx:0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee|idem-refresh-fail-2",
        },
        body: rpc("tools/call"),
      }),
      "rid-refresh-fail-2",
      {
        rows: [enabledRow()],
        store: new InMemorySessionStore(),
        forwarder: mockForwarder((ctx) => {
          forwardedToken =
            (ctx as { idpAccessToken?: string }).idpAccessToken ?? "";
          return new Response("ok");
        }),
        idpFor: () => idp,
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );
    expect(res?.status).toBe(200);
    expect(forwardedToken).toBe("kc-probe-ephemeral");
    expect(tokenHits).toBe(2);
    expect(res?.headers.get(SESSION_TOKEN_HEADER)).toBeNull();
    expect(res?.headers.get("PAYMENT-RESPONSE")).toBeTruthy();
  });

  it("token-only path ignores session header (no remint/reuse auth)", async () => {
    resetOpeningHopInflightForTests();
    let forwards = 0;
    const res = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          [SESSION_TOKEN_HEADER]: "ignored-session-token",
        },
        body: rpc("tools/call"),
      }),
      "rid-token-ignored",
      {
        rows: [enabledRow()],
        store: new InMemorySessionStore(),
        forwarder: mockForwarder(() => {
          forwards += 1;
          return new Response("should-not-forward");
        }),
        idpFor: () => mockIdp(),
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );
    expect(res?.status).toBe(402);
    expect(forwards).toBe(0);
    expect(res?.headers.get(SESSION_TOKEN_HEADER)).toBeNull();
    expect(res?.headers.get("payment-response")).toBeNull();
  });

  it("evicts Keycloak cache on paid-hop upstream 403 (AppSec #87 residual Lead 2)", async () => {
    resetOpeningHopInflightForTests();
    resetIdpRemintRateWindowForTests();
    let tokenHits = 0;
    const idp = new KeycloakClientCredentials({
      tokenUrl: "http://127.0.0.1:9/token",
      kind: "mcp",
      scope: "mcp-servers-restricted/dummy-fixture",
      clientSecret: "dummy",
      fetchImpl: async () => {
        tokenHits += 1;
        return new Response(
          JSON.stringify({
            access_token: `kc-${tokenHits}`,
            expires_in: 300,
          }),
          { status: 200 },
        );
      },
    });
    let upstreamCalls = 0;
    const forwarder = mockForwarder(() => {
      upstreamCalls += 1;
      if (upstreamCalls === 1) {
        return new Response("forbidden", { status: 403 });
      }
      return new Response("ok");
    });
    const denied = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          "X-Mock-Payment":
            "eip155:84532:0xabc|tx:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa|idem-403-a",
        },
        body: rpc("tools/call"),
      }),
      "rid-403-denied",
      {
        rows: [enabledRow({ sessionRateLimit: 10 })],
        store: new InMemorySessionStore(),
        forwarder,
        idpFor: () => idp,
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );
    expect(denied?.status).toBe(424);
    expect(denied?.headers.get(SESSION_TOKEN_HEADER)).toBeNull();
    const hitsAfterDeny = tokenHits;
    const retry = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          "X-Mock-Payment":
            "eip155:84532:0xabc|tx:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb|idem-403-b",
        },
        body: rpc("tools/call"),
      }),
      "rid-403-retry",
      {
        rows: [enabledRow({ sessionRateLimit: 10 })],
        store: new InMemorySessionStore(),
        forwarder,
        idpFor: () => idp,
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );
    expect(retry?.status).toBe(200);
    expect(tokenHits).toBeGreaterThan(hitsAfterDeny);
    expect(retry?.headers.get(SESSION_TOKEN_HEADER)).toBeNull();
  });

  it("enforces isolate-wide remint global cap (AppSec #87 residual 2)", async () => {
    const cap = idpRemintGlobalCapForTests();
    const store = new InMemorySessionStore();
    const row = enabledRow({ sessionRateLimit: 100, sessionCallCap: 100 });
    for (let i = 0; i < cap; i += 1) {
      let okLeft = 1;
      const idp = new KeycloakClientCredentials({
        tokenUrl: "http://127.0.0.1:9/token",
        kind: "mcp",
        scope: "mcp-servers-restricted/dummy-fixture",
        clientSecret: "dummy",
        fetchImpl: async () => {
          if (okLeft > 0) {
            okLeft -= 1;
            return new Response(
              JSON.stringify({ access_token: `kc-${i}`, expires_in: 300 }),
              { status: 200 },
            );
          }
          return new Response("down", { status: 500 });
        },
      });
      const hex = i.toString(16).padStart(64, "0");
      const res = await handlePaidSessionRequest(
        new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "Mcp-Method": "tools/call",
            "X-Mock-Payment": `eip155:84532:0xabc|tx:${hex}|idem-global-${i}`,
          },
          body: rpc("tools/call"),
        }),
        `rid-global-${i}`,
        {
          rows: [row],
          store,
          forwarder: mockForwarder(() => new Response("ok")),
          idpFor: () => idp,
          paymentGate: createHeaderMockPaymentGate(),
          sessionSigningKey: SIGNING_KEY,
        },
      );
      expect(res?.status).toBe(200);
    }
    expect(idpRemintGlobalCountForTests()).toBe(cap);

    let okLeft = 1;
    const overflowIdp = new KeycloakClientCredentials({
      tokenUrl: "http://127.0.0.1:9/token",
      kind: "mcp",
      scope: "mcp-servers-restricted/dummy-fixture",
      clientSecret: "dummy",
      fetchImpl: async () => {
        if (okLeft > 0) {
          okLeft -= 1;
          return new Response(
            JSON.stringify({ access_token: "kc-overflow", expires_in: 300 }),
            { status: 200 },
          );
        }
        return new Response("down", { status: 500 });
      },
    });
    const overflow = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          "X-Mock-Payment":
            "eip155:84532:0xabc|tx:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb|idem-global-overflow",
        },
        body: rpc("tools/call"),
      }),
      "rid-global-overflow",
      {
        rows: [row],
        store,
        forwarder: mockForwarder(() => new Response("should-not")),
        idpFor: () => overflowIdp,
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );
    expect(overflow?.status).toBe(429);
    expect(idpRemintGlobalCountForTests()).toBe(cap);
  });

  it("evicts Keycloak cache on paid-hop upstream 401 (AppSec #87 Lead 2)", async () => {
    resetOpeningHopInflightForTests();
    resetIdpRemintRateWindowForTests();
    let tokenHits = 0;
    const idp = new KeycloakClientCredentials({
      tokenUrl: "http://127.0.0.1:9/token",
      kind: "mcp",
      scope: "mcp-servers-restricted/dummy-fixture",
      clientSecret: "dummy",
      fetchImpl: async () => {
        tokenHits += 1;
        return new Response(
          JSON.stringify({
            access_token: `kc-${tokenHits}`,
            expires_in: 300,
          }),
          { status: 200 },
        );
      },
    });
    let upstreamCalls = 0;
    let lastForwardedToken = "";
    const forwarder = mockForwarder((ctx) => {
      upstreamCalls += 1;
      lastForwardedToken =
        (ctx as { idpAccessToken?: string }).idpAccessToken ?? "";
      if (upstreamCalls === 1) {
        return new Response("unauthorized", { status: 401 });
      }
      return new Response("ok");
    });

    const denied = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          "X-Mock-Payment":
            "eip155:84532:0xabc|tx:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb|idem-401-a",
        },
        body: rpc("tools/call"),
      }),
      "rid-401-denied",
      {
        rows: [enabledRow()],
        store: new InMemorySessionStore(),
        forwarder,
        idpFor: () => idp,
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );
    expect(denied?.status).toBe(424);
    expect(denied?.headers.get(SESSION_TOKEN_HEADER)).toBeNull();
    const hitsAfterDeny = tokenHits;
    const tokenAfterDeny = lastForwardedToken;

    const retry = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          "X-Mock-Payment":
            "eip155:84532:0xabc|tx:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc|idem-401-b",
        },
        body: rpc("tools/call"),
      }),
      "rid-401-retry",
      {
        rows: [enabledRow()],
        store: new InMemorySessionStore(),
        forwarder,
        idpFor: () => idp,
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );
    expect(retry?.status).toBe(200);
    expect(tokenHits).toBeGreaterThan(hitsAfterDeny);
    expect(lastForwardedToken).not.toBe(tokenAfterDeny);
    expect(retry?.headers.get(SESSION_TOKEN_HEADER)).toBeNull();
  });

  it("evicts Keycloak cache when MCP prime maps registry 401 to 424 (Security #87)", async () => {
    const store = new InMemorySessionStore();
    let tokenHits = 0;
    const idp = new KeycloakClientCredentials({
      tokenUrl: "http://127.0.0.1:9/token",
      kind: "mcp",
      scope: "mcp-servers-restricted/dummy-fixture",
      clientSecret: "dummy",
      fetchImpl: async () => {
        tokenHits += 1;
        return new Response(
          JSON.stringify({
            access_token: `kc-prime-${tokenHits}`,
            expires_in: 300,
          }),
          { status: 200 },
        );
      },
    });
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
          return new Response("unauthorized", { status: 401 });
        }
        return new Response("unexpected", { status: 500 });
      },
    });
    const row = enabledRow();
    const mintScope = assembleKeycloakMintScope(row.requiredScope, row.kind);

    const openRes = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          "X-Mock-Payment":
            "eip155:84532:0xabc|tx:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb|idem-prime-401-evict",
        },
        body: rpc("tools/call"),
      }),
      "rid-prime-401-open",
      {
        rows: [row],
        store,
        forwarder,
        idpFor: () => idp,
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );
    expect(openRes?.status).toBe(424);
    expect(openRes?.headers.get(SESSION_TOKEN_HEADER)).toBeNull();
    const body = (await openRes!.clone().json()) as {
      error?: string;
      upstream_stage?: string;
    };
    expect(body.error).toBe("registry_forbidden");
    expect(tokenHits).toBeGreaterThanOrEqual(1);
    // Rejected bearer must not remain peekable after prime→424 normalization.
    expect(idp.peekCachedAccessToken(mintScope).ok).toBe(false);
  });

  it("registry forwarder rejects open redirects and attaches Keycloak bearer", async () => {
    let upstreamUrl = "";
    let auth = "";
    let accept = "";
    const forwarder = new RegistryGatewayForwarder({
      baseUrl: "http://127.0.0.1:9",
      paymentAud: "aud",
      signingKey: PAYMENT_KEY,
      fetchImpl: async (url, init) => {
        upstreamUrl = String(url);
        const headers = new Headers(init?.headers);
        auth = headers.get("authorization") ?? "";
        accept = headers.get("accept") ?? "";
        return new Response("{}", { status: 200 });
      },
    });
    const res = await forwarder.forward(
      {
        requestId: "r",
        kind: "mcp",
        slug: "dummy-fixture",
        gatewayPath: "/dummy-fixture",
        idpAccessToken: "kc",
        payment: {
          payer: "eip155:84532:0xabc",
          settleRef: "tx:aa",
          sessionExp: 1_700_000_000,
        },
      },
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          authorization: "Bearer forged",
          "x-autopilot-x": "1",
          "content-type": "application/json",
          // Client-only Accept (Gate 2 Hermes) must not reach FastMCP as-is.
          Accept: "application/json",
        },
        body: "{}",
      }),
    );
    expect(res.status).toBe(200);
    expect(upstreamUrl.startsWith("http://127.0.0.1:9/")).toBe(true);
    expect(auth).toBe("Bearer kc");
    expect(accept).toBe(REGISTRY_UPSTREAM_ACCEPT);
  });
});
