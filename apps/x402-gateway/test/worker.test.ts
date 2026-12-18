import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

describe("x402 gateway Worker (stub default)", () => {
  it("reports health stub without credential/arming booleans", async () => {
    const response = await SELF.fetch("https://worker.test/healthz", {
      headers: { "X-Request-ID": "caller-controlled" },
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toEqual({
      status: "ok",
      service: "x402-gateway",
      monetization_gateway_mode: "stub",
      x402_settle_mode: "stub",
      worker_version: "vitest-default-worker-version",
    });
    expect(response.headers.get("X-TerraHash-Worker-Version")).toBe(
      "vitest-default-worker-version",
    );
    expect(response.headers.get("X-TerraHash-Worker-Version-Tag")).toBeNull();
    expect(response.headers.get("X-Request-ID")).not.toBe("caller-controlled");
    expect(response.headers.get("X-Request-ID")).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });

  it("returns independent server-generated correlation IDs", async () => {
    const first = await SELF.fetch("https://worker.test/healthz");
    const second = await SELF.fetch("https://worker.test/healthz");

    expect(first.headers.get("X-Request-ID")).not.toBe(
      second.headers.get("X-Request-ID"),
    );
  });

  it("rejects unsupported health methods", async () => {
    const response = await SELF.fetch("https://worker.test/healthz", {
      method: "POST",
    });

    expect(response.status).toBe(405);
    expect(response.headers.get("Allow")).toBe("GET");
    expect(response.headers.get("X-Request-ID")).toBeTruthy();
  });

  it("serves SealKeeper discovery docs without paid resources in stub mode", async () => {
    const wellKnown = await SELF.fetch("https://worker.test/.well-known/x402");
    expect(wellKnown.status).toBe(200);
    expect(wellKnown.headers.get("Content-Type")).toBe(
      "application/json; charset=utf-8",
    );
    expect(wellKnown.headers.get("Access-Control-Allow-Origin")).toBeNull();
    const wellKnownBody = (await wellKnown.json()) as {
      resources?: unknown;
      ownershipProofs?: unknown;
    };
    expect(wellKnownBody.resources).toEqual([]);
    expect(wellKnownBody).not.toHaveProperty("ownershipProofs");

    const openapi = await SELF.fetch("https://worker.test/openapi.json");
    expect(openapi.status).toBe(200);
    const openapiBody = (await openapi.json()) as {
      openapi?: string;
      servers?: Array<{ url?: string }>;
      paths?: Record<string, unknown>;
    };
    expect(openapiBody.openapi).toBe("3.1.0");
    expect(openapiBody.servers?.[0]?.url).toBe("https://worker.test");
    expect(openapiBody.paths).toEqual({});
  });

  it.each([
    "/",
    "/payments",
    "/v1/invocations",
    "/v1/paid/ping",
    "/v1/paid/insights/network-overview",
    "/v1/paid/mcp/dummy-fixture",
    "/v1/paid/mcp/btc-insights",
    "/v1/paid/agent/dummy-fixture",
    "/.well-known/agent-card.json",
    "/unknown",
  ])("denies unconfigured path %s in stub mode", async (path) => {
    const response = await SELF.fetch(`https://worker.test${path}`, {
      method:
        path === "/v1/invocations" ||
        path === "/payments" ||
        path.startsWith("/v1/paid/mcp/") ||
        path.startsWith("/v1/paid/agent/")
          ? "POST"
          : "GET",
      headers: { "Content-Type": "application/json" },
      body:
        path === "/v1/invocations" ||
        path === "/payments" ||
        path.startsWith("/v1/paid/mcp/") ||
        path.startsWith("/v1/paid/agent/")
          ? "{}"
          : undefined,
    });
    expect(response.status).toBe(404);
    expect(response.headers.get("X-Request-ID")).toBeTruthy();
    expect(response.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });
});
