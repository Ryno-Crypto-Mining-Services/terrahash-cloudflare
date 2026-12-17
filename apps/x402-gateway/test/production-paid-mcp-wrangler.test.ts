/**
 * Fail closed if env.production omits vars/bindings the paid MCP route
 * needs (Keycloak token/issuer, registry allowlist + Fetcher, durable
 * SESSION_LEDGER). Live Worker already has the URL vars and REGISTRY_GATEWAY;
 * a deploy from wrangler.json must not drop them.
 */
import { describe, expect, it } from "vitest";
import wranglerJson from "../wrangler.json";

const PRODUCTION_ISSUER =
  "https://mcp-gateway.rynocrypto.com/realms/mcp-gateway";
const PRODUCTION_TOKEN_URL =
  "https://mcp-gateway.rynocrypto.com/realms/mcp-gateway/protocol/openid-connect/token";
const PRODUCTION_REGISTRY_BASE = "https://mcp-gateway.rynocrypto.com";

type WranglerVars = Record<string, string | undefined>;

describe("production wrangler paid MCP bindings", () => {
  const production = wranglerJson.env.production;
  const staging = wranglerJson.env.staging;
  const defaultVars = wranglerJson.vars as WranglerVars;
  const defaultConfig = wranglerJson as {
    services?: unknown;
    durable_objects?: unknown;
  };
  const stagingConfig = staging as {
    vars: WranglerVars;
    services?: unknown;
    durable_objects?: unknown;
  };

  it("persists console logs without invocation header dumps", () => {
    for (const observability of [
      wranglerJson.observability,
      staging.observability,
      production.observability,
    ]) {
      expect(observability.logs.enabled).toBe(true);
      expect(observability.logs.persist).toBe(true);
      expect(observability.logs.invocation_logs).toBe(false);
    }
  });

  it("keeps the event-stream HTTP 200 challenge flag off in every env", () => {
    expect(defaultVars.X402_MCP_EVENT_STREAM_CHALLENGE_200).toBe("false");
    expect(staging.vars.X402_MCP_EVENT_STREAM_CHALLENGE_200).toBe("false");
    expect(production.vars.X402_MCP_EVENT_STREAM_CHALLENGE_200).toBe("false");
  });

  it("pins Keycloak issuer/token URL, registry base URL, and REGISTRY_GATEWAY", () => {
    expect(production.vars.KEYCLOAK_ISSUER).toBe(PRODUCTION_ISSUER);
    expect(production.vars.KEYCLOAK_TOKEN_URL).toBe(PRODUCTION_TOKEN_URL);
    expect(production.vars.REGISTRY_GATEWAY_BASE_URL).toBe(
      PRODUCTION_REGISTRY_BASE,
    );
    expect(production.services).toEqual([
      {
        binding: "REGISTRY_GATEWAY",
        service: "terrahash-registry-gateway-proxy-production",
      },
    ]);
  });

  it("pins SESSION_LEDGER Durable Object and durable session store", () => {
    expect(production.vars.X402_SESSION_STORE_BACKEND).toBe("durable");
    expect(production.durable_objects.bindings).toEqual([
      { name: "SESSION_LEDGER", class_name: "SessionLedgerDO" },
    ]);
    expect(production.migrations).toEqual([
      {
        tag: "session-ledger-v1",
        new_sqlite_classes: ["SessionLedgerDO"],
      },
    ]);
  });

  it("does not put paid MCP URL vars or REGISTRY_GATEWAY on the default env", () => {
    expect(defaultVars.KEYCLOAK_ISSUER).toBeUndefined();
    expect(defaultVars.KEYCLOAK_TOKEN_URL).toBeUndefined();
    expect(defaultVars.REGISTRY_GATEWAY_BASE_URL).toBeUndefined();
    expect(defaultVars.X402_SESSION_STORE_BACKEND).toBeUndefined();
    expect(defaultConfig.services).toBeUndefined();
    expect(defaultConfig.durable_objects).toBeUndefined();
  });

  it("keeps staging REGISTRY_GATEWAY on the staging proxy (not production)", () => {
    expect(stagingConfig.services).toEqual([
      {
        binding: "REGISTRY_GATEWAY",
        service: "terrahash-registry-gateway-proxy-staging",
      },
    ]);
    expect(stagingConfig.vars.X402_SESSION_STORE_BACKEND).toBeUndefined();
    expect(stagingConfig.durable_objects).toBeUndefined();
  });
});
