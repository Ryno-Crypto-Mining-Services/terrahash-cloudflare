import { env, SELF } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { allowedRegistryHost } from "../src/env";

describe("registry-gateway-proxy", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("fails closed when ALLOWED_REGISTRY_HOST is absent", () => {
    expect(allowedRegistryHost({})).toBe("");
    expect(allowedRegistryHost({ ALLOWED_REGISTRY_HOST: "   " })).toBe("");
  });

  it("normalizes an explicit ALLOWED_REGISTRY_HOST", () => {
    expect(
      allowedRegistryHost({
        ALLOWED_REGISTRY_HOST: "MCP-GATEWAY.RYNOCRYPTO.COM.",
      }),
    ).toBe("mcp-gateway.rynocrypto.com");
  });

  it("returns 500 when allowlist env is missing at runtime", async () => {
    const upstream = vi.fn(async () => new Response("ok", { status: 200 }));
    vi.stubGlobal("fetch", upstream);

    const response = await worker.fetch(
      new Request("https://proxy.example/registry/btc-insights/", {
        method: "POST",
        body: "{}",
      }),
      {},
    );

    expect(response.status).toBe(500);
    expect(await response.text()).toBe("Misconfigured");
    expect(upstream).not.toHaveBeenCalled();
  });

  it("rebuilds service-binding hostname onto allowlisted registry host", async () => {
    const seen: {
      url: string;
      authorization: string | null;
      mcp: string | null;
      connection: string | null;
      host: string | null;
      contentLength: string | null;
      acceptEncoding: string | null;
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
          host: headers.get("Host"),
          contentLength: headers.get("Content-Length"),
          acceptEncoding: headers.get("Accept-Encoding"),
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
            Host: "terrahash-registry-gateway-proxy-local",
            "Content-Length": "2",
            "Accept-Encoding": "gzip, br",
            "Proxy-Connection": "keep-alive",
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
    expect(seen[0]?.host).toBeNull();
    expect(seen[0]?.contentLength).toBeNull();
    expect(seen[0]?.acceptEncoding).toBeNull();
  });

  it("exposes allowlisted host from wrangler env binding", () => {
    expect(allowedRegistryHost(env)).toBe("mcp-gateway.rynocrypto.com");
  });
});
