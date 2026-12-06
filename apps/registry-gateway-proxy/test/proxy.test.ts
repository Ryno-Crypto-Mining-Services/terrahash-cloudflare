import { env, SELF } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import {
  PINNED_ALLOWED_REGISTRY_HOST,
  allowedRegistryHost,
} from "../src/env";

describe("registry-gateway-proxy", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("fails closed when ALLOWED_REGISTRY_HOST is absent", () => {
    expect(allowedRegistryHost({})).toBe("");
    expect(allowedRegistryHost({ ALLOWED_REGISTRY_HOST: "   " })).toBe("");
  });

  it("normalizes an explicit ALLOWED_REGISTRY_HOST to the pin", () => {
    expect(
      allowedRegistryHost({
        ALLOWED_REGISTRY_HOST: "MCP-GATEWAY.RYNOCRYPTO.COM.",
      }),
    ).toBe(PINNED_ALLOWED_REGISTRY_HOST);
  });

  it("fails closed when ALLOWED_REGISTRY_HOST is not the pinned host", () => {
    expect(
      allowedRegistryHost({ ALLOWED_REGISTRY_HOST: "evil.example.com" }),
    ).toBe("");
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
      cookie: string | null;
      cfAccess: string | null;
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
          cookie: headers.get("Cookie"),
          cfAccess: headers.get("cf-access-client-secret"),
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
            Cookie: "session=evil",
            "cf-access-client-secret": "must-not-forward",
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
    expect(seen[0]?.cookie).toBeNull();
    expect(seen[0]?.cfAccess).toBeNull();
  });

  it("rejects DELETE /api/servers/admin?x=1 with Cookie/cf-access/host/payment", async () => {
    const upstream = vi.fn(async () => new Response("leaked", { status: 200 }));
    vi.stubGlobal("fetch", upstream);

    const response = await SELF.fetch(
      new Request(
        "https://terrahash-registry-gateway-proxy-local/api/servers/admin?x=1",
        {
          method: "DELETE",
          headers: {
            Cookie: "session=evil",
            "cf-access-client-secret": "must-not-forward",
            Host: "terrahash-registry-gateway-proxy-local",
            "X-TerraHash-Payment-Context": "signed-payment",
            Authorization: "Bearer should-not-matter",
          },
        },
      ),
    );

    expect(response.status).toBe(403);
    expect(await response.text()).toBe("Forbidden");
    expect(upstream).not.toHaveBeenCalled();
  });

  it("allows DELETE under /registry/ for MCP session teardown", async () => {
    const upstream = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", upstream);

    const response = await SELF.fetch(
      new Request(
        "https://terrahash-registry-gateway-proxy-local/registry/btc-insights/",
        {
          method: "DELETE",
          headers: {
            Authorization: "Bearer teardown",
            "mcp-session-id": "sess-1",
            "MCP-Protocol-Version": "2025-06-18",
            Cookie: "must-strip",
          },
        },
      ),
    );

    expect(response.status).toBe(204);
    expect(upstream).toHaveBeenCalledTimes(1);
    const init = upstream.mock.calls[0]?.[1] as RequestInit | undefined;
    const headers = new Headers(init?.headers);
    expect(headers.get("Authorization")).toBe("Bearer teardown");
    expect(headers.get("mcp-session-id")).toBe("sess-1");
    expect(headers.get("Cookie")).toBeNull();
  });

  it("exposes allowlisted host from wrangler env binding", () => {
    expect(allowedRegistryHost(env)).toBe(PINNED_ALLOWED_REGISTRY_HOST);
  });
});

