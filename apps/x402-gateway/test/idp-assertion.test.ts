/**
 * private_key_jwt mint — unique jti per assertion; no static replay.
 * Local/Vitest only; does not hit live Keycloak.
 */
import { beforeAll, describe, expect, it } from "vitest";
import {
  mintPrivateKeyJwtAssertion,
  PRIVATE_KEY_JWT_DEFAULT_LIFETIME_SEC,
} from "../src/idp/assertion";
import {
  CLIENT_ASSERTION_TYPE_JWT_BEARER,
  KeycloakClientCredentials,
} from "../src/idp/keycloak";
import {
  idpClientAssertion,
  idpClientSecretForKind,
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
  expect(parts).toHaveLength(3);
  const padded = parts[1].replace(/-/g, "+").replace(/_/g, "/");
  const pad =
    padded.length % 4 === 0 ? "" : "=".repeat(4 - (padded.length % 4));
  return JSON.parse(atob(padded + pad)) as Record<string, unknown>;
}

function decodeJwtHeader(jwt: string): Record<string, unknown> {
  const parts = jwt.split(".");
  const padded = parts[0].replace(/-/g, "+").replace(/_/g, "/");
  const pad =
    padded.length % 4 === 0 ? "" : "=".repeat(4 - (padded.length % 4));
  return JSON.parse(atob(padded + pad)) as Record<string, unknown>;
}

describe("mintPrivateKeyJwtAssertion", () => {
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

  it("mints RS256 assertions with distinct jti values", async () => {
    const a = await mintPrivateKeyJwtAssertion({
      clientId: "x402-worker-mcp",
      audience: "https://example.test/realms/mcp-gateway",
      privateKeyPem,
      kid: "mcp-1",
      nowMs: () => 1_700_000_000_000,
    });
    const b = await mintPrivateKeyJwtAssertion({
      clientId: "x402-worker-mcp",
      audience: "https://example.test/realms/mcp-gateway",
      privateKeyPem,
      kid: "mcp-1",
      nowMs: () => 1_700_000_000_000,
    });
    expect(a.ok).toBe(true);
    expect(b.ok).toBe(true);
    if (!a.ok || !b.ok) {
      return;
    }
    expect(a.jti).not.toBe(b.jti);
    expect(a.assertion).not.toBe(b.assertion);

    const payloadA = decodeJwtPayload(a.assertion);
    const headerA = decodeJwtHeader(a.assertion);
    expect(headerA.alg).toBe("RS256");
    expect(headerA.kid).toBe("mcp-1");
    expect(payloadA.iss).toBe("x402-worker-mcp");
    expect(payloadA.sub).toBe("x402-worker-mcp");
    expect(payloadA.aud).toBe("https://example.test/realms/mcp-gateway");
    expect(payloadA.jti).toBe(a.jti);
    expect(payloadA.exp).toBe(
      Math.floor(1_700_000_000_000 / 1000) +
        PRIVATE_KEY_JWT_DEFAULT_LIFETIME_SEC,
    );

    const payloadB = decodeJwtPayload(b.assertion);
    expect(payloadB.jti).toBe(b.jti);
    expect(payloadB.jti).not.toBe(payloadA.jti);
  });

  it("rejects invalid PEM", async () => {
    const bad = await mintPrivateKeyJwtAssertion({
      clientId: "x402-worker-mcp",
      audience: "https://example.test/realms/mcp-gateway",
      privateKeyPem: "not-a-pem",
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.reason).toBe("keycloak_assertion_private_key_invalid");
    }
  });
});

describe("KeycloakClientCredentials private_key_jwt mint", () => {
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

  it("sends a fresh client_assertion (unique jti) on every token request", async () => {
    const bodies: string[] = [];
    let jtiSeq = 0;
    const client = new KeycloakClientCredentials({
      tokenUrl: "http://127.0.0.1:9/token",
      issuer: "https://example.test/realms/mcp-gateway",
      kind: "mcp",
      scope: "mcp-servers-restricted/btc-insights",
      privateKeyPem,
      privateKeyKid: "mcp-kid",
      clientSecret: "must-not-send",
      assertionJti: () => `jti-${++jtiSeq}`,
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

    const params0 = new URLSearchParams(bodies[0]);
    const params1 = new URLSearchParams(bodies[1]);
    expect(params0.get("client_assertion_type")).toBe(
      CLIENT_ASSERTION_TYPE_JWT_BEARER,
    );
    expect(params1.get("client_assertion_type")).toBe(
      CLIENT_ASSERTION_TYPE_JWT_BEARER,
    );
    expect(bodies[0]).not.toContain("client_secret=");
    expect(bodies[1]).not.toContain("client_secret=");

    const assert0 = params0.get("client_assertion");
    const assert1 = params1.get("client_assertion");
    expect(assert0).toBeTruthy();
    expect(assert1).toBeTruthy();
    expect(assert0).not.toBe(assert1);

    const jti0 = decodeJwtPayload(assert0!).jti;
    const jti1 = decodeJwtPayload(assert1!).jti;
    expect(jti0).toBe("jti-1");
    expect(jti1).toBe("jti-2");
    expect(jti0).not.toBe(jti1);
  });
});

describe("IdP env bindings — per-kind private keys", () => {
  it("reads distinct MCP / AGENT private keys and kids", () => {
    const env = {
      X402_IDP_PRIVATE_KEY_MCP:
        "-----BEGIN PRIVATE KEY-----\nmcp\n-----END PRIVATE KEY-----",
      X402_IDP_PRIVATE_KEY_AGENT:
        "-----BEGIN PRIVATE KEY-----\nagent\n-----END PRIVATE KEY-----",
      X402_IDP_JWKS_KID_MCP: "mcp-kid",
      X402_IDP_JWKS_KID_AGENT: "agent-kid",
      X402_IDP_CLIENT_SECRET_MCP: "mcp-secret",
      X402_IDP_CLIENT_SECRET_AGENT: "agent-secret",
      X402_IDP_CLIENT_ASSERTION: "ignored.static.jwt",
      X402_IDP_CLIENT_ASSERTION_MCP: "ignored.mcp.jwt",
    };
    expect(idpPrivateKeyForKind(env, "mcp")).toContain("mcp");
    expect(idpPrivateKeyForKind(env, "agent")).toContain("agent");
    expect(idpJwksKidForKind(env, "mcp")).toBe("mcp-kid");
    expect(idpJwksKidForKind(env, "agent")).toBe("agent-kid");
    expect(idpClientSecretForKind(env, "mcp")).toBe("mcp-secret");
    expect(idpClientSecretForKind(env, "agent")).toBe("agent-secret");
    // Static assertion path removed — helpers always return empty.
    expect(idpClientAssertion(env)).toBe("");
  });

  it("does not fall back to shared secret when per-kind empty (AppSec #55 L1)", () => {
    const env = { X402_IDP_CLIENT_SECRET: "shared" };
    expect(idpClientSecretForKind(env, "mcp")).toBe("");
    expect(idpClientSecretForKind(env, "agent")).toBe("");
  });
});
