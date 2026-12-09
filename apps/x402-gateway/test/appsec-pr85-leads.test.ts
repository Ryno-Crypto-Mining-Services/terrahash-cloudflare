/**
 * AppSec PR #85 leads (local harness only).
 * L2: Worker-authored 502 JSON field allowlist.
 * L4: existing-token forward throw → 502 + session (aligned with first-payment).
 */

import { describe, expect, it, beforeEach } from "vitest";
import { KeycloakClientCredentials } from "../src/idp/keycloak";
import {
  createHeaderMockPaymentGate,
  handlePaidSessionRequest,
  resetFreeRateWindowForTests,
} from "../src/session-handler";
import { InMemorySessionStore } from "../src/session-store";
import { SESSION_TOKEN_HEADER } from "../src/upstream/headers";
import {
  markWorkerAuthoredUpstreamError,
  type UpstreamForwarder,
} from "../src/upstream/types";
import type { PaidRouteRow } from "../src/paid-routes";

const SIGNING_KEY = "test-session-signing-key-not-a-secret-for-ci";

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

function mockIdp(): KeycloakClientCredentials {
  return new KeycloakClientCredentials({
    tokenUrl: "http://127.0.0.1:9/token",
    kind: "mcp",
    scope: "mcp-servers-restricted/dummy-fixture",
    clientSecret: "dummy",
    fetchImpl: async () =>
      new Response(
        JSON.stringify({ access_token: "kc-token", expires_in: 300 }),
        { status: 200 },
      ),
  });
}

function rpc(method: string): string {
  if (method === "tools/call") {
    return JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params: { name: "fixture_tool", arguments: {} },
    });
  }
  return JSON.stringify({ jsonrpc: "2.0", id: 1, method });
}

describe("AppSec PR #85 L2 — Worker-authored 502 allowlist", () => {
  beforeEach(() => {
    resetFreeRateWindowForTests();
  });

  it("drops non-allowlisted fields from Worker-authored paid 502", async () => {
    const store = new InMemorySessionStore();
    const forwarder: UpstreamForwarder = {
      forward: async () =>
        markWorkerAuthoredUpstreamError(
          new Response(
            JSON.stringify({
              error: "upstream_error",
              upstream_stage: "mcp_session_prime",
              reason: "MCP initialize upstream unavailable.",
              evil: "should-not-leak",
              detail: { nested: true },
            }),
            {
              status: 502,
              headers: { "content-type": "application/json" },
            },
          ),
        ),
    };

    const res = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          "X-Mock-Payment":
            "eip155:84532:0xabc|tx:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb|idem-l2",
        },
        body: rpc("tools/call"),
      }),
      "rid-l2",
      {
        rows: [enabledRow()],
        store,
        forwarder,
        idpFor: () => mockIdp(),
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );

    expect(res!.status).toBe(502);
    // Q5: opening registry failure is pre-settle — no session token.
    expect(res!.headers.get(SESSION_TOKEN_HEADER)).toBeNull();
    const body = (await res!.json()) as Record<string, unknown>;
    expect(body).toEqual({
      error: "upstream_error",
      upstream_stage: "mcp_session_prime",
      reason: "MCP initialize upstream unavailable.",
    });
    expect(body.evil).toBeUndefined();
    expect(body.detail).toBeUndefined();
  });
});

describe("AppSec PR #85 L4 — token-path forward throw is 502", () => {
  beforeEach(() => {
    resetFreeRateWindowForTests();
  });

  it("existing session forward throw returns 502 with same session token", async () => {
    const store = new InMemorySessionStore();
    let calls = 0;
    const forwarder: UpstreamForwarder = {
      forward: async () => {
        calls += 1;
        if (calls === 1) {
          return new Response(
            JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }),
            {
              status: 200,
              headers: { "content-type": "application/json" },
            },
          );
        }
        throw new Error("token-path boom");
      },
    };

    const open = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          "X-Mock-Payment":
            "eip155:84532:0xabc|tx:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc|idem-l4",
        },
        body: rpc("tools/call"),
      }),
      "rid-l4-open",
      {
        rows: [enabledRow()],
        store,
        forwarder,
        idpFor: () => mockIdp(),
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );
    expect(open!.status).toBe(200);
    const token = open!.headers.get(SESSION_TOKEN_HEADER);
    expect(token).toBeTruthy();

    const reuse = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          [SESSION_TOKEN_HEADER]: token!,
        },
        body: rpc("tools/call"),
      }),
      "rid-l4-reuse",
      {
        rows: [enabledRow()],
        store,
        forwarder,
        idpFor: () => mockIdp(),
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );

    expect(reuse!.status).toBe(502);
    expect(reuse!.headers.get(SESSION_TOKEN_HEADER)).toBe(token);
    const body = (await reuse!.json()) as {
      error?: string;
      session_issued?: boolean;
    };
    expect(body.error).toBe("upstream_error");
    expect(body.session_issued).toBe(true);
  });
});
