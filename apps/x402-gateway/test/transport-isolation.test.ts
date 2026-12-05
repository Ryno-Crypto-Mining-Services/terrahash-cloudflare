import { describe, expect, it, vi } from "vitest";
import {
  hasRegistryGatewayFetcher,
  hostnameOfUrl,
  keycloakRegistryHostsIsolated,
  registryTransportIsolated,
  resolveRegistryFetchImpl,
  wrapRegistryFetcher,
} from "../src/upstream/transport";

describe("TA-345 registry transport isolation", () => {
  it("parses hostnames case-insensitively", () => {
    expect(hostnameOfUrl("https://MCP-Gateway.Example/realms/x")).toBe(
      "mcp-gateway.example",
    );
    expect(hostnameOfUrl("not-a-url")).toBeNull();
  });

  it("treats same host as not isolated", () => {
    expect(
      keycloakRegistryHostsIsolated(
        "https://mcp-gateway.rynocrypto.com/realms/mcp-gateway/protocol/openid-connect/token",
        "https://mcp-gateway.rynocrypto.com/registry/",
      ),
    ).toBe(false);
  });

  it("treats distinct hosts as isolated", () => {
    expect(
      keycloakRegistryHostsIsolated(
        "https://mcp-gateway.rynocrypto.com/realms/mcp-gateway/protocol/openid-connect/token",
        "https://registry.internal.example/registry/",
      ),
    ).toBe(true);
    expect(
      keycloakRegistryHostsIsolated(
        "http://127.0.0.1:9/token",
        "http://localhost:9/",
      ),
    ).toBe(true);
  });

  it("accepts Fetcher binding even when hosts match", () => {
    expect(
      registryTransportIsolated({
        tokenUrl:
          "https://mcp-gateway.rynocrypto.com/realms/mcp-gateway/protocol/openid-connect/token",
        registryBaseUrl: "https://mcp-gateway.rynocrypto.com/",
        hasRegistryFetcher: true,
      }),
    ).toBe(true);
    expect(
      registryTransportIsolated({
        tokenUrl:
          "https://mcp-gateway.rynocrypto.com/realms/mcp-gateway/protocol/openid-connect/token",
        registryBaseUrl: "https://mcp-gateway.rynocrypto.com/",
        hasRegistryFetcher: false,
      }),
    ).toBe(false);
  });

  it("detects REGISTRY_GATEWAY Fetcher presence", () => {
    expect(hasRegistryGatewayFetcher({})).toBe(false);
    expect(
      hasRegistryGatewayFetcher({
        REGISTRY_GATEWAY: {
          fetch: async () => new Response("ok"),
        },
      }),
    ).toBe(true);
  });

  it("wraps Fetcher via Reflect without sharing Keycloak channel", async () => {
    const seen: string[] = [];
    const binding = {
      fetch: vi.fn(async (input: RequestInfo | URL) => {
        seen.push(String(input));
        return new Response("bound", { status: 200 });
      }),
    };
    const fetchImpl = wrapRegistryFetcher(binding);
    const res = await fetchImpl(
      "https://mcp-gateway.rynocrypto.com/registry/btc-insights/",
      { method: "POST", body: "{}" },
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("bound");
    expect(binding.fetch).toHaveBeenCalledTimes(1);
    expect(seen[0]).toContain("/registry/btc-insights/");
  });

  it("resolveRegistryFetchImpl returns undefined without binding", () => {
    expect(resolveRegistryFetchImpl({})).toBeUndefined();
  });

  it("resolveRegistryFetchImpl returns wrapped Fetcher when bound", async () => {
    const binding = {
      fetch: async () => new Response("via-binding", { status: 201 }),
    };
    const fetchImpl = resolveRegistryFetchImpl({ REGISTRY_GATEWAY: binding });
    expect(fetchImpl).toBeTypeOf("function");
    if (!fetchImpl) {
      throw new Error("expected fetchImpl");
    }
    const res = await fetchImpl("https://registry.example/x", {
      method: "GET",
    });
    expect(res.status).toBe(201);
    expect(await res.text()).toBe("via-binding");
  });
});
