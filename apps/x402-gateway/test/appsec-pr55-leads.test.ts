/**
 * AppSec PR #55 — local/Vitest only. No live Keycloak / production token URL.
 *
 * Lead 1 (low): shared X402_IDP_CLIENT_SECRET fallback undoes per-kind key
 * split. When agent private key + per-kind agent secret are unset, agent mint
 * must fail-closed (keycloak_client_credential_missing), not POST the shared
 * mcp-era client_secret.
 */
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  idpClientSecret,
  idpClientSecretForKind,
  idpPrivateKeyForKind,
  type WorkerEnv,
} from "../src/env";
import {
  keycloakClientFor,
  resetKeycloakClientCacheForTests,
} from "../src/index";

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

describe("AppSec PR #55 Lead 1 — no shared client_secret fallback across kinds", () => {
  let mcpPrivateKeyPem = "";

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
    mcpPrivateKeyPem = bytesToPem(pkcs8, "PRIVATE KEY");
  });

  beforeEach(() => {
    resetKeycloakClientCacheForTests();
  });

  it("idpClientSecretForKind does not fall back to shared X402_IDP_CLIENT_SECRET", () => {
    const env = {
      X402_IDP_CLIENT_SECRET: "shared-must-not-leak-to-agent",
      X402_IDP_CLIENT_SECRET_MCP: "",
      // agent per-kind intentionally unset
    } as WorkerEnv;
    expect(idpClientSecret(env)).toBe("shared-must-not-leak-to-agent");
    expect(idpClientSecretForKind(env, "mcp")).toBe("");
    expect(idpClientSecretForKind(env, "agent")).toBe("");
  });

  it("agent-kind mint fail-closes when only MCP private key + shared secret are set", async () => {
    const env = {
      KEYCLOAK_TOKEN_URL: "http://127.0.0.1:9/token",
      KEYCLOAK_ISSUER: "https://example.test/realms/mcp-gateway",
      X402_IDP_PRIVATE_KEY_MCP: mcpPrivateKeyPem,
      X402_IDP_CLIENT_SECRET: "shared-must-not-appear-in-agent-body",
      // X402_IDP_PRIVATE_KEY_AGENT unset
      // X402_IDP_CLIENT_SECRET_AGENT unset
    } as WorkerEnv;

    expect(idpPrivateKeyForKind(env, "mcp").length).toBeGreaterThan(0);
    expect(idpPrivateKeyForKind(env, "agent")).toBe("");
    expect(idpClientSecretForKind(env, "agent")).toBe("");

    let postedBody: string | null = null;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (_url, init) => {
      postedBody = String(init?.body ?? "");
      return new Response(
        JSON.stringify({ access_token: "should-not-mint", expires_in: 60 }),
        { status: 200 },
      );
    }) as typeof fetch;

    try {
      const client = keycloakClientFor(
        env,
        "agent",
        "mcp-servers-restricted/dummy-fixture",
      );
      const result = await client.getAccessToken(
        "mcp-servers-restricted/dummy-fixture",
      );
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.reason).toBe("keycloak_client_credential_missing");
      }
      expect(postedBody).toBeNull();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("mcp-kind still mints private_key_jwt when MCP private key is present", async () => {
    const env = {
      KEYCLOAK_TOKEN_URL: "http://127.0.0.1:9/token",
      KEYCLOAK_ISSUER: "https://example.test/realms/mcp-gateway",
      X402_IDP_PRIVATE_KEY_MCP: mcpPrivateKeyPem,
      X402_IDP_CLIENT_SECRET: "shared-must-not-appear-when-pem-present",
    } as WorkerEnv;

    const bodies: string[] = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (_url, init) => {
      bodies.push(String(init?.body ?? ""));
      return new Response(
        JSON.stringify({ access_token: "mcp-token", expires_in: 60 }),
        { status: 200 },
      );
    }) as typeof fetch;

    try {
      const client = keycloakClientFor(
        env,
        "mcp",
        "mcp-servers-restricted/dummy-fixture",
      );
      const result = await client.getAccessToken(
        "mcp-servers-restricted/dummy-fixture",
      );
      expect(result.ok).toBe(true);
      expect(bodies).toHaveLength(1);
      expect(bodies[0]).toContain("client_assertion=");
      expect(bodies[0]).not.toContain("client_secret=");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("per-kind local/test client_secret still works when private key unset", async () => {
    const env = {
      KEYCLOAK_TOKEN_URL: "http://127.0.0.1:9/token",
      X402_IDP_CLIENT_SECRET_AGENT: "agent-local-only",
      X402_IDP_CLIENT_SECRET: "shared-must-not-win",
    } as WorkerEnv;

    const bodies: string[] = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (_url, init) => {
      bodies.push(String(init?.body ?? ""));
      return new Response(
        JSON.stringify({ access_token: "agent-local", expires_in: 60 }),
        { status: 200 },
      );
    }) as typeof fetch;

    try {
      const client = keycloakClientFor(
        env,
        "agent",
        "mcp-servers-restricted/dummy-fixture",
      );
      const result = await client.getAccessToken(
        "mcp-servers-restricted/dummy-fixture",
      );
      expect(result.ok).toBe(true);
      expect(bodies).toHaveLength(1);
      expect(bodies[0]).toContain("client_secret=agent-local-only");
      expect(bodies[0]).not.toContain("shared-must-not-win");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
