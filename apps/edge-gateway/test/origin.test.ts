import { describe, expect, it } from "vitest";
import {
  EDGE_GATEWAY_HEADER,
  EDGE_PRINCIPAL_HEADER,
  EDGE_TENANT_HEADER,
  ORIGIN_AUTH_HEADER,
  buildOriginRequest,
  originBaseUrl,
  parseProxyPaths,
  shouldProxyPath,
} from "../src/origin";

describe("origin proxy helpers", () => {
  it("parses allowlisted proxy paths with a safe default", () => {
    expect([...parseProxyPaths(undefined)]).toEqual(["/v1/invocations"]);
    expect([...parseProxyPaths("/v1/invocations,/healthz")]).toEqual([
      "/v1/invocations",
      "/healthz",
    ]);
    expect([...parseProxyPaths("https://evil.example/")]).toEqual([
      "/v1/invocations",
    ]);
  });

  it("requires a configured http(s) origin base URL", () => {
    expect(originBaseUrl({})).toBeNull();
    expect(originBaseUrl({ ORIGIN_BASE_URL: "   " })).toBeNull();
    expect(originBaseUrl({ ORIGIN_BASE_URL: "ftp://x" })).toBeNull();
    expect(originBaseUrl({ ORIGIN_BASE_URL: "https://origin.test/api/" })).toBe(
      "https://origin.test/api",
    );
  });

  it("only proxies allowlisted paths when origin is configured", () => {
    const env = {
      ORIGIN_BASE_URL: "https://origin.test",
      ORIGIN_PROXY_PATHS: "/v1/invocations",
    };
    expect(shouldProxyPath("/v1/invocations", env)).toBe(true);
    expect(shouldProxyPath("/demo.json", env)).toBe(false);
    expect(shouldProxyPath("/v1/invocations", {})).toBe(false);
  });

  it("builds an authenticated origin request and strips forged identity", async () => {
    const inbound = new Request("https://worker.test/v1/invocations?x=1", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Autopilot-Origin-Auth": "forged",
        "X-Autopilot-Tenant-Id": "attacker",
        Authorization: "Bearer stolen",
        "PAYMENT-CONTEXT": "signed.jwt.here",
      },
      body: '{"request_id":"r1"}',
    });

    const originRequest = await buildOriginRequest(
      inbound,
      {
        ORIGIN_BASE_URL: "https://origin.test",
        ORIGIN_AUTH_SECRET: "real-secret",
        EDGE_TENANT_ID: "local",
        EDGE_PRINCIPAL_ID: "local",
        MONETIZATION_GATEWAY_MODE: "stub",
      },
      "req-edge-1",
    );

    expect(originRequest).not.toBeNull();
    expect(originRequest!.url).toBe("https://origin.test/v1/invocations?x=1");
    expect(originRequest!.headers.get(ORIGIN_AUTH_HEADER)).toBe("real-secret");
    expect(originRequest!.headers.get(EDGE_TENANT_HEADER)).toBe("local");
    expect(originRequest!.headers.get(EDGE_PRINCIPAL_HEADER)).toBe("local");
    expect(originRequest!.headers.get(EDGE_GATEWAY_HEADER)).toBe("stub");
    expect(originRequest!.headers.get("X-Request-ID")).toBe("req-edge-1");
    expect(originRequest!.headers.get("PAYMENT-CONTEXT")).toBe(
      "signed.jwt.here",
    );
    expect(originRequest!.headers.get("Authorization")).toBeNull();
  });

  it("refuses to build an origin request without a shared secret", async () => {
    const inbound = new Request("https://worker.test/v1/invocations", {
      method: "POST",
      body: "{}",
    });
    expect(
      await buildOriginRequest(
        inbound,
        { ORIGIN_BASE_URL: "https://origin.test" },
        "req",
      ),
    ).toBeNull();
  });
});
