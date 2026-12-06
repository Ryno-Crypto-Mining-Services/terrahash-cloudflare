import { env, SELF } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import worker, { canonicalizePath } from "../src/index";
import { PINNED_ALLOWED_REGISTRY_HOST, allowedRegistryHost } from "../src/env";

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
      cfRay: string | null;
      xff: string | null;
      signalAborted: boolean | undefined;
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
          cfRay: headers.get("cf-ray"),
          xff: headers.get("x-forwarded-for"),
          signalAborted: init?.signal?.aborted,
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
            "cf-ray": "fake-ray",
            "x-forwarded-for": "1.2.3.4",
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
    expect(seen[0]?.cfRay).toBeNull();
    expect(seen[0]?.xff).toBeNull();
    expect(seen[0]?.signalAborted).toBe(false);
  });

  it("forwards request.signal so cancelled hops abort upstream", async () => {
    const controller = new AbortController();
    let seenSignal: AbortSignal | undefined;
    const upstream = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        seenSignal = init?.signal ?? undefined;
        return new Response("ok", { status: 200 });
      },
    );
    vi.stubGlobal("fetch", upstream);

    const response = await worker.fetch(
      new Request("https://proxy.example/registry/btc-insights/", {
        method: "POST",
        body: "{}",
        signal: controller.signal,
      }),
      { ALLOWED_REGISTRY_HOST: PINNED_ALLOWED_REGISTRY_HOST },
    );

    expect(response.status).toBe(200);
    expect(seenSignal).toBe(controller.signal);
    controller.abort();
    expect(seenSignal?.aborted).toBe(true);
  });

  it("rejects bare /registry root", async () => {
    const upstream = vi.fn(async () => new Response("leaked", { status: 200 }));
    vi.stubGlobal("fetch", upstream);

    const response = await SELF.fetch(
      new Request("https://terrahash-registry-gateway-proxy-local/registry", {
        method: "POST",
        body: "{}",
      }),
    );

    expect(response.status).toBe(403);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("rejects methods outside GET/HEAD/POST/DELETE before upstream", async () => {
    const upstream = vi.fn(async () => new Response("leaked", { status: 200 }));
    vi.stubGlobal("fetch", upstream);

    for (const method of ["PUT", "PATCH", "OPTIONS"] as const) {
      const response = await SELF.fetch(
        new Request(
          "https://terrahash-registry-gateway-proxy-local/registry/btc-insights/",
          {
            method,
            ...(method === "OPTIONS" ? {} : { body: "{}" }),
          },
        ),
      );
      expect(response.status).toBe(405);
      expect(await response.text()).toBe("Method Not Allowed");
    }
    expect(upstream).not.toHaveBeenCalled();
  });

  it("rejects encoded traversal beyond /registry/", async () => {
    expect(canonicalizePath("/registry/..%2fapi/servers/admin")).toBe(
      "/api/servers/admin",
    );

    const upstream = vi.fn(async () => new Response("leaked", { status: 200 }));
    vi.stubGlobal("fetch", upstream);

    const response = await SELF.fetch(
      new Request(
        "https://terrahash-registry-gateway-proxy-local/registry/..%2fapi/servers/admin",
        {
          method: "DELETE",
          headers: {
            Cookie: "session=evil",
            Authorization: "Bearer should-not-matter",
          },
        },
      ),
    );

    expect(response.status).toBe(403);
    expect(upstream).not.toHaveBeenCalled();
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
    const upstream = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) =>
        new Response(null, { status: 204 }),
    );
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
    const init = upstream.mock.calls[0]?.[1];
    const headers = new Headers(init?.headers);
    expect(headers.get("Authorization")).toBe("Bearer teardown");
    expect(headers.get("mcp-session-id")).toBe("sess-1");
    expect(headers.get("Cookie")).toBeNull();
  });

  it("injects pin only via Miniflare test bindings (not top-level wrangler)", () => {
    expect(allowedRegistryHost(env)).toBe(PINNED_ALLOWED_REGISTRY_HOST);
  });
});
