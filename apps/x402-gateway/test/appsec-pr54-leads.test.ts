/**
 * AppSec PR #54 — local/Vitest only. No live Keycloak / production token URL.
 * Proves static clientAssertion is resent verbatim on every mint (Lead 1).
 */
import { describe, expect, it } from "vitest";
import {
  KEYCLOAK_CLIENT_AGENT,
  KEYCLOAK_CLIENT_MCP,
  KeycloakClientCredentials,
} from "../src/idp/keycloak";
import { idpClientAssertion, idpClientSecret } from "../src/env";

describe("AppSec PR #54 Lead 1 — static private_key_jwt assertion reuse", () => {
  it("resends the same client_assertion string on every token request", async () => {
    const assertion = "eyJhbGciOiJSUzI1NiJ9.REDACTED_STATIC_ASSERTION.sig";
    const bodies: string[] = [];
    const client = new KeycloakClientCredentials({
      tokenUrl: "http://127.0.0.1:9/token",
      kind: "mcp",
      scope: "mcp-servers-restricted/btc-insights",
      clientAssertion: assertion,
      clientSecret: "should-not-send",
      // Force cache miss between calls so both hit the token endpoint.
      nowMs: (() => {
        let t = 0;
        return () => {
          t += 120_000;
          return t;
        };
      })(),
      fetchImpl: async (_url, init) => {
        bodies.push(String(init?.body ?? ""));
        return new Response(
          JSON.stringify({ access_token: "t", expires_in: 60 }),
          { status: 200 },
        );
      },
    });

    const a = await client.getAccessToken(
      "mcp-servers-restricted/btc-insights",
    );
    const b = await client.getAccessToken(
      "mcp-servers-restricted/dummy-fixture",
    );
    expect(a.ok).toBe(true);
    expect(b.ok).toBe(true);
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toContain(
      `client_assertion=${encodeURIComponent(assertion)}`,
    );
    expect(bodies[1]).toContain(
      `client_assertion=${encodeURIComponent(assertion)}`,
    );
    expect(bodies[0]).not.toContain("client_secret=");
    expect(bodies[1]).not.toContain("client_secret=");
    // Identical assertion bytes reused — bearer-secret risk if long-lived.
    const assert0 = new URLSearchParams(bodies[0]).get("client_assertion");
    const assert1 = new URLSearchParams(bodies[1]).get("client_assertion");
    expect(assert0).toBe(assertion);
    expect(assert1).toBe(assertion);
    expect(assert0).toBe(assert1);
  });
});

describe("AppSec PR #54 Lead 2 — shared Worker bindings for both clients", () => {
  it("env helpers expose a single assertion + secret for mcp and agent", () => {
    const env = {
      X402_IDP_CLIENT_ASSERTION: "shared.assertion.jwt",
      X402_IDP_CLIENT_SECRET: "shared-secret",
    };
    expect(idpClientAssertion(env)).toBe("shared.assertion.jwt");
    expect(idpClientSecret(env)).toBe("shared-secret");
    // Distinct client ids — one static assertion JWT cannot have sub= both.
    expect(KEYCLOAK_CLIENT_MCP).toBe("x402-worker-mcp");
    expect(KEYCLOAK_CLIENT_AGENT).toBe("x402-worker-agent");
    expect(KEYCLOAK_CLIENT_MCP).not.toBe(KEYCLOAK_CLIENT_AGENT);
  });
});
