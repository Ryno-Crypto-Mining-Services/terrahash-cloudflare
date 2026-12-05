import { env, SELF } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { allowedRegistryHost } from "../src/env";

describe("registry-gateway-proxy", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("defaults ALLOWED_REGISTRY_HOST to mcp-gateway.rynocrypto.com", () => {
    expect(allowedRegistryHost({})).toBe("mcp-gateway.rynocrypto.com");
    expect(
      allowedRegistryHost({
        ALLOWED_REGISTRY_HOST: "MCP-GATEWAY.RYNOCRYPTO.COM.",
      }),
    ).toBe("mcp-gateway.rynocrypto.com");
  });

  it("rebuilds service-binding hostname onto allowlisted registry host", async () => {
    const seen: {
      url: string;
      authorization: string | null;
      mcp: string | null;
      connection: string | null;
    }[] = [];
    const upstream = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        const headers = new Headers(
          input instanceof Request ? input.headers : init?.headers,
        );
        seen.push({
          url,
          authorization: headers.get("Authorization"),
          mcp: headers.get("Mcp-Method"),
          connection: headers.get("Connection"),
        });
        return new Response("ok", { status: 200 });
      },
    );
    vi.stubGlobal("fetch", upstream);

    const response = await SELF.fetch(
      new Request(
        "https://terrahash-registry-gateway-proxy-local/registry/btc-insights/",
        {
          method: "POST",
          headers: {
            Authorization: "Bearer test",
            "Mcp-Method": "initialize",
            Connection: "close",
          },
          body: "{}",
        },
      ),
    );

    expect(response.status).toBe(200);
    expect(await response.text()).toBe("ok");
    expect(upstream).toHaveBeenCalledTimes(1);
    expect(seen[0]?.url).toBe(
      "https://mcp-gateway.rynocrypto.com/registry/btc-insights/",
    );
    expect(seen[0]?.authorization).toBe("Bearer test");
    expect(seen[0]?.mcp).toBe("initialize");
    expect(seen[0]?.connection).toBeNull();
  });

  it("exposes allowlisted host from env binding", () => {
    expect(allowedRegistryHost(env)).toBe("mcp-gateway.rynocrypto.com");
  });
});
