import { describe, expect, it, vi } from "vitest";
import { wasPaidHopDispatched } from "../src/upstream/types";
import { mcpSessionPrimeFailureResponse } from "../src/upstream/mcp-session";
import {
  hasRegistryGatewayFetcher,
  hostnameOfUrl,
  keycloakRegistryHostsIsolated,
  normalizeHostname,
  registryTransportIsolated,
  resolvePaidRegistryFetchImpl,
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

  it("normalizes trailing dots and loopback aliases (AppSec #89 L2)", () => {
    expect(normalizeHostname("mcp.example.com.")).toBe("mcp.example.com");
    expect(normalizeHostname("MCP.Example.COM.")).toBe("mcp.example.com");
    expect(normalizeHostname("localhost")).toBe("__loopback__");
    expect(normalizeHostname("127.0.0.1")).toBe("__loopback__");
    expect(normalizeHostname("::1")).toBe("__loopback__");
    expect(normalizeHostname("[::1]")).toBe("__loopback__");
  });

  it("treats same host as not isolated", () => {
    expect(
      keycloakRegistryHostsIsolated(
        "https://mcp-gateway.rynocrypto.com/realms/mcp-gateway/protocol/openid-connect/token",
        "https://mcp-gateway.rynocrypto.com/registry/",
      ),
    ).toBe(false);
  });

  it("does not treat trailing-dot hosts as isolated (AppSec #89 L2)", () => {
    expect(
      keycloakRegistryHostsIsolated(
        "https://mcp.example.com./realms/x/protocol/openid-connect/token",
        "https://mcp.example.com/registry/",
      ),
    ).toBe(false);
  });

  it("does not treat loopback aliases as isolated (AppSec #89 L2)", () => {
    expect(
      keycloakRegistryHostsIsolated(
        "http://localhost:9/token",
        "http://127.0.0.1:9/",
      ),
    ).toBe(false);
    expect(
      keycloakRegistryHostsIsolated(
        "http://[::1]:9/token",
        "http://127.0.0.1:9/",
      ),
    ).toBe(false);
  });

  it("treats distinct non-loopback hosts as isolated", () => {
    expect(
      keycloakRegistryHostsIsolated(
        "https://mcp-gateway.rynocrypto.com/realms/mcp-gateway/protocol/openid-connect/token",
        "https://registry.internal.example/registry/",
      ),
    ).toBe(true);
    expect(
      keycloakRegistryHostsIsolated(
        "http://keycloak.localhost:9/token",
        "http://127.0.0.1:9/",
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

  it("wraps Fetcher and pins request host to allowlisted base (AppSec #89 L1)", async () => {
    const seen: string[] = [];
    const binding = {
      fetch: vi.fn(async (input: RequestInfo | URL) => {
        seen.push(String(input));
        return new Response("bound", { status: 200 });
      }),
    };
    const fetchImpl = wrapRegistryFetcher(
      binding,
      "https://mcp-gateway.rynocrypto.com/",
    );
    const res = await fetchImpl(
      "https://mcp-gateway.rynocrypto.com/registry/btc-insights/",
      { method: "POST", body: "{}" },
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("bound");
    expect(binding.fetch).toHaveBeenCalledTimes(1);
    expect(seen[0]).toContain("/registry/btc-insights/");

    await expect(
      fetchImpl("https://evil.example/registry/", { method: "POST" }),
    ).rejects.toThrow(/not allowlisted/);
    expect(binding.fetch).toHaveBeenCalledTimes(1);
  });

  it("resolveRegistryFetchImpl returns undefined without binding", () => {
    expect(
      resolveRegistryFetchImpl({}, "https://registry.example/"),
    ).toBeUndefined();
  });

  it("resolveRegistryFetchImpl returns host-pinned Fetcher when bound", async () => {
    const binding = {
      fetch: async () => new Response("via-binding", { status: 201 }),
    };
    const fetchImpl = resolveRegistryFetchImpl(
      { REGISTRY_GATEWAY: binding },
      "https://registry.example/",
    );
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

  it("resolvePaidRegistryFetchImpl skips binding when settle is off (AppSec #89 L1)", () => {
    const binding = {
      fetch: async () => new Response("should-not-run", { status: 500 }),
    };
    expect(
      resolvePaidRegistryFetchImpl({
        sessionSettle: false,
        env: { REGISTRY_GATEWAY: binding },
        registryBaseUrl: "https://registry.example/",
      }),
    ).toBeUndefined();
    expect(
      resolvePaidRegistryFetchImpl({
        sessionSettle: true,
        env: { REGISTRY_GATEWAY: binding },
        registryBaseUrl: "https://registry.example/",
      }),
    ).toBeTypeOf("function");
  });

  it("prime failure response does not leave a paid-hop charge mark", () => {
    const res = mcpSessionPrimeFailureResponse(
      {
        ok: false,
        status: 0,
        message: "MCP initialize upstream unavailable.",
      },
      "req-test",
    );
    expect(wasPaidHopDispatched(res)).toBe(false);
  });
});
