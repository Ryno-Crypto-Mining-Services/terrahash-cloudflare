/**
 * AppSec PR #54 — local/Vitest only. No live Keycloak / production token URL.
 *
 * Lead 1 (static assertion reuse) and Lead 2 (shared bindings) are fixed by
 * per-request private_key_jwt mint + per-kind private key secrets.
 * This file guards the fix: assertions must differ (fresh jti) and env
 * helpers expose distinct MCP / AGENT private keys.
 */
import { beforeAll, describe, expect, it } from "vitest";
import {
  KEYCLOAK_CLIENT_AGENT,
  KEYCLOAK_CLIENT_MCP,
  KeycloakClientCredentials,
} from "../src/idp/keycloak";
import {
  idpClientAssertion,
  idpJwksKidForKind,
  idpPrivateKeyForKind,
} from "../src/env";

function bytesToPem(buffer: ArrayBuffer, label: string): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (const b of bytes) {
    binary += String.fromCharCode(b);
  }
  const b64 = btoa(binary);
  const lines = b64.match(/.{1,64}/g) ?? [b64];
  return `-----BEGIN ${label}-----\n${lines.join("\n")}\n-----END ${label}-----`;
}

function decodeJwtPayload(jwt: string): Record<string, unknown> {
  const parts = jwt.split(".");
  const padded = parts[1].replace(/-/g, "+").replace(/_/g, "/");
  const pad =
    padded.length % 4 === 0 ? "" : "=".repeat(4 - (padded.length % 4));
  return JSON.parse(atob(padded + pad)) as Record<string, unknown>;
}

describe("AppSec PR #54 Lead 1 — fresh private_key_jwt per token request", () => {
  let privateKeyPem = "";

  beforeAll(async () => {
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
    privateKeyPem = bytesToPem(pkcs8, "PRIVATE KEY");
  });

  it("mints distinct client_assertion strings (unique jti) on each mint", async () => {
    const bodies: string[] = [];
    let n = 0;
    const client = new KeycloakClientCredentials({
      tokenUrl: "http://127.0.0.1:9/token",
      issuer: "https://example.test/realms/mcp-gateway",
      kind: "mcp",
      scope: "mcp-servers-restricted/btc-insights",
      privateKeyPem,
      assertionJti: () => `lead1-${++n}`,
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

    const assert0 = new URLSearchParams(bodies[0]).get("client_assertion");
    const assert1 = new URLSearchParams(bodies[1]).get("client_assertion");
    expect(assert0).toBeTruthy();
    expect(assert1).toBeTruthy();
    expect(assert0).not.toBe(assert1);
    expect(decodeJwtPayload(assert0!).jti).toBe("lead1-1");
    expect(decodeJwtPayload(assert1!).jti).toBe("lead1-2");
    expect(bodies[0]).not.toContain("client_secret=");
    expect(bodies[1]).not.toContain("client_secret=");
  });
});

describe("AppSec PR #54 Lead 2 — per-kind Worker private key bindings", () => {
  it("env helpers expose distinct private keys for mcp and agent", () => {
    const env = {
      X402_IDP_PRIVATE_KEY_MCP: "pem-mcp",
      X402_IDP_PRIVATE_KEY_AGENT: "pem-agent",
      X402_IDP_JWKS_KID_MCP: "kid-mcp",
      X402_IDP_JWKS_KID_AGENT: "kid-agent",
      X402_IDP_CLIENT_ASSERTION: "legacy.static.should.be.ignored",
    };
    expect(idpPrivateKeyForKind(env, "mcp")).toBe("pem-mcp");
    expect(idpPrivateKeyForKind(env, "agent")).toBe("pem-agent");
    expect(idpJwksKidForKind(env, "mcp")).toBe("kid-mcp");
    expect(idpJwksKidForKind(env, "agent")).toBe("kid-agent");
    expect(idpPrivateKeyForKind(env, "mcp")).not.toBe(
      idpPrivateKeyForKind(env, "agent"),
    );
    // Static assertion path removed.
    expect(idpClientAssertion(env)).toBe("");
    expect(KEYCLOAK_CLIENT_MCP).toBe("x402-worker-mcp");
    expect(KEYCLOAK_CLIENT_AGENT).toBe("x402-worker-agent");
    expect(KEYCLOAK_CLIENT_MCP).not.toBe(KEYCLOAK_CLIENT_AGENT);
  });
});
