import { describe, expect, it } from "vitest";
import {
  assembleKeycloakMintScope,
  KeycloakClientCredentials,
  MCP_GATEWAY_WEB_OBO_SUBJECT_SCOPE,
} from "../src/idp/keycloak";
import {
  createHeaderMockPaymentGate,
  handlePaidSessionRequest,
} from "../src/session-handler";
import { InMemorySessionStore } from "../src/session-store";
import type { PaidRouteRow } from "../src/paid-routes";
import type { UpstreamForwarder } from "../src/upstream/types";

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
    ...overrides,
  };
}

describe("assembleKeycloakMintScope", () => {
  it("appends OBO subject scope for mcp beside path requiredScope", () => {
    expect(
      assembleKeycloakMintScope("mcp-servers-restricted/btc-insights", "mcp"),
    ).toBe(
      `mcp-servers-restricted/btc-insights ${MCP_GATEWAY_WEB_OBO_SUBJECT_SCOPE}`,
    );
  });

  it("appends OBO subject scope for agent (registry OBO)", () => {
    expect(
      assembleKeycloakMintScope("agents-restricted/dummy-fixture", "agent"),
    ).toBe(
      `agents-restricted/dummy-fixture ${MCP_GATEWAY_WEB_OBO_SUBJECT_SCOPE}`,
    );
  });

  it("does not duplicate when already present", () => {
    const once = assembleKeycloakMintScope(
      `mcp-servers-restricted/btc-insights ${MCP_GATEWAY_WEB_OBO_SUBJECT_SCOPE}`,
      "mcp",
    );
    expect(once).toBe(
      `mcp-servers-restricted/btc-insights ${MCP_GATEWAY_WEB_OBO_SUBJECT_SCOPE}`,
    );
  });

  it("does not inject stock mcp-servers-restricted/read|execute", () => {
    const scope = assembleKeycloakMintScope(
      "mcp-servers-restricted/btc-insights",
      "mcp",
    );
    expect(scope).not.toContain("mcp-servers-restricted/read");
    expect(scope).not.toContain("mcp-servers-restricted/execute");
    expect(scope.split(/\s+/)).toEqual([
      "mcp-servers-restricted/btc-insights",
      MCP_GATEWAY_WEB_OBO_SUBJECT_SCOPE,
    ]);
  });

  it("returns empty for blank requiredScope", () => {
    expect(assembleKeycloakMintScope("   ", "mcp")).toBe("");
  });
});

describe("session mint posts assembled scope", () => {
  it("requests path + OBO subject on client_credentials for mcp open", async () => {
    const scopesPosted: string[] = [];
    const idp = new KeycloakClientCredentials({
      tokenUrl: "http://127.0.0.1:9/token",
      kind: "mcp",
      scope: "unused-placeholder",
      clientSecret: "dummy",
      fetchImpl: async (_url, init) => {
        const body = new URLSearchParams(String(init?.body ?? ""));
        scopesPosted.push(body.get("scope") ?? "");
        return new Response(
          JSON.stringify({ access_token: "kc-token", expires_in: 300 }),
          { status: 200 },
        );
      },
    });
    const forwarder: UpstreamForwarder = {
      forward: async () =>
        new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }), {
          status: 200,
        }),
    };

    const res = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/mcp/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
          "X-Mock-Payment":
            "eip155:84532:0xabc|tx:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa|idem-obo-1",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
        }),
      }),
      "rid-obo-1",
      {
        rows: [enabledRow()],
        store: new InMemorySessionStore(),
        forwarder,
        idpFor: () => idp,
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );

    expect(res?.status).toBe(200);
    expect(scopesPosted.length).toBeGreaterThanOrEqual(1);
    for (const scope of scopesPosted) {
      expect(scope).toBe(
        `mcp-servers-restricted/dummy-fixture ${MCP_GATEWAY_WEB_OBO_SUBJECT_SCOPE}`,
      );
      expect(scope).not.toContain("mcp-servers-restricted/read");
    }
  });

  it("requests path + OBO subject for agent kind", async () => {
    const scopesPosted: string[] = [];
    const idp = new KeycloakClientCredentials({
      tokenUrl: "http://127.0.0.1:9/token",
      kind: "agent",
      scope: "unused-placeholder",
      clientSecret: "dummy",
      fetchImpl: async (_url, init) => {
        const body = new URLSearchParams(String(init?.body ?? ""));
        scopesPosted.push(body.get("scope") ?? "");
        return new Response(
          JSON.stringify({ access_token: "kc-agent", expires_in: 300 }),
          { status: 200 },
        );
      },
    });
    const forwarder: UpstreamForwarder = {
      forward: async () =>
        new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }), {
          status: 200,
        }),
    };

    const res = await handlePaidSessionRequest(
      new Request("https://worker.test/v1/paid/agent/dummy-fixture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "message/send",
          "X-Mock-Payment":
            "eip155:84532:0xabc|tx:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb|idem-obo-2",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "message/send",
        }),
      }),
      "rid-obo-2",
      {
        rows: [
          enabledRow({
            kind: "agent",
            requiredScope: "agents-restricted/dummy-fixture",
          }),
        ],
        store: new InMemorySessionStore(),
        forwarder,
        idpFor: () => idp,
        paymentGate: createHeaderMockPaymentGate(),
        sessionSigningKey: SIGNING_KEY,
      },
    );

    expect(res?.status).toBe(200);
    expect(scopesPosted.length).toBeGreaterThanOrEqual(1);
    for (const scope of scopesPosted) {
      expect(scope).toBe(
        `agents-restricted/dummy-fixture ${MCP_GATEWAY_WEB_OBO_SUBJECT_SCOPE}`,
      );
    }
  });
});
