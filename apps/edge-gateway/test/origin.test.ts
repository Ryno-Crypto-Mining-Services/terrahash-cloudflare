import { describe, expect, it } from "vitest";
import {
  CF_ACCESS_CLIENT_ID_HEADER,
  CF_ACCESS_CLIENT_SECRET_HEADER,
  EDGE_GATEWAY_HEADER,
  EDGE_PRINCIPAL_HEADER,
  EDGE_TENANT_HEADER,
  MAX_ORIGIN_REQUEST_BODY_BYTES,
  ORIGIN_AUTH_HEADER,
  OriginRequestBodyTooLargeError,
  accessServiceTokenHeaders,
  buildOriginRequest,
  isPlausiblePaymentContextJwt,
  monetizationGatewayMode,
  originBaseUrl,
  parseProxyPaths,
  requiresPaymentContext,
  shouldProxyPath,
} from "../src/origin";

describe("origin proxy helpers", () => {
  it("parses allowlisted proxy paths with a safe default", () => {
    expect([...parseProxyPaths(undefined)]).toEqual(["/v1/invocations"]);
    expect([...parseProxyPaths("/v1/invocations,/healthz")]).toEqual([
      "/v1/invocations",
      "/healthz",
    ]);
    expect([...parseProxyPaths("v1/invocations")]).toEqual([]);
    expect([...parseProxyPaths("https://evil.example/")]).toEqual([]);
    expect([...parseProxyPaths("/v1/invocations,invalid")]).toEqual([]);
    expect([...parseProxyPaths("")]).toEqual([]);
  });

  it("requires HTTPS except for loopback HTTP origins", () => {
    expect(originBaseUrl({})).toBeNull();
    expect(originBaseUrl({ ORIGIN_BASE_URL: "   " })).toBeNull();
    expect(originBaseUrl({ ORIGIN_BASE_URL: "ftp://x" })).toBeNull();
    expect(originBaseUrl({ ORIGIN_BASE_URL: "http://origin.test" })).toBeNull();
    expect(
      originBaseUrl({ ORIGIN_BASE_URL: "http://localhost:8000/api/" }),
    ).toBe("http://localhost:8000/api");
    expect(originBaseUrl({ ORIGIN_BASE_URL: "http://127.0.0.1:8000" })).toBe(
      "http://127.0.0.1:8000",
    );
    expect(originBaseUrl({ ORIGIN_BASE_URL: "http://[::1]:8000" })).toBe(
      "http://[::1]:8000",
    );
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
        "CF-Access-Client-Id": "forged-client-id",
        "CF-Access-Client-Secret": "forged-client-secret",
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
    expect(originRequest!.headers.get(CF_ACCESS_CLIENT_ID_HEADER)).toBeNull();
    expect(
      originRequest!.headers.get(CF_ACCESS_CLIENT_SECRET_HEADER),
    ).toBeNull();
  });

  it("attaches Access service-token headers when both secrets are set", async () => {
    const inbound = new Request("https://worker.test/v1/invocations", {
      method: "POST",
      headers: {
        "CF-Access-Client-Id": "client-forged",
        "CF-Access-Client-Secret": "secret-forged",
      },
      body: "{}",
    });
    const originRequest = await buildOriginRequest(
      inbound,
      {
        ORIGIN_BASE_URL: "https://origin.api.rynocrypto.com",
        ORIGIN_AUTH_SECRET: "real-secret",
        CF_ACCESS_CLIENT_ID: "edge-gateway-client-id",
        CF_ACCESS_CLIENT_SECRET: "edge-gateway-client-secret",
      },
      "req-access",
    );
    expect(originRequest).not.toBeNull();
    expect(originRequest!.headers.get(CF_ACCESS_CLIENT_ID_HEADER)).toBe(
      "edge-gateway-client-id",
    );
    expect(originRequest!.headers.get(CF_ACCESS_CLIENT_SECRET_HEADER)).toBe(
      "edge-gateway-client-secret",
    );
    expect(originRequest!.headers.get(ORIGIN_AUTH_HEADER)).toBe("real-secret");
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

  it("refuses an incomplete Access service-token pair", async () => {
    const inbound = new Request("https://worker.test/v1/invocations", {
      method: "POST",
      body: "{}",
    });
    expect(
      await buildOriginRequest(
        inbound,
        {
          ORIGIN_BASE_URL: "https://origin.test",
          ORIGIN_AUTH_SECRET: "real-secret",
          CF_ACCESS_CLIENT_ID: "only-id",
        },
        "req",
      ),
    ).toBeNull();
    expect(
      await buildOriginRequest(
        inbound,
        {
          ORIGIN_BASE_URL: "https://origin.test",
          ORIGIN_AUTH_SECRET: "real-secret",
          CF_ACCESS_CLIENT_SECRET: "only-secret",
        },
        "req",
      ),
    ).toBeNull();
  });

  it("classifies Access service-token env as none, pair, or incomplete", () => {
    expect(accessServiceTokenHeaders({})).toEqual({ kind: "none" });
    expect(
      accessServiceTokenHeaders({
        CF_ACCESS_CLIENT_ID: "id",
        CF_ACCESS_CLIENT_SECRET: "secret",
      }),
    ).toEqual({
      kind: "pair",
      clientId: "id",
      clientSecret: "secret",
    });
    expect(accessServiceTokenHeaders({ CF_ACCESS_CLIENT_ID: "id" })).toEqual({
      kind: "incomplete",
    });
  });

  it("rejects request bodies larger than the byte-counted limit", async () => {
    const inbound = new Request("https://worker.test/v1/invocations", {
      method: "POST",
      body: "x".repeat(MAX_ORIGIN_REQUEST_BODY_BYTES + 1),
    });

    await expect(
      buildOriginRequest(
        inbound,
        {
          ORIGIN_BASE_URL: "https://origin.test",
          ORIGIN_AUTH_SECRET: "real-secret",
        },
        "req",
      ),
    ).rejects.toBeInstanceOf(OriginRequestBodyTooLargeError);
  });

  it("normalizes Monetization Gateway mode and payment-context requirement", () => {
    expect(monetizationGatewayMode({})).toBe("stub");
    expect(monetizationGatewayMode({ MONETIZATION_GATEWAY_MODE: "stub" })).toBe(
      "stub",
    );
    expect(
      monetizationGatewayMode({ MONETIZATION_GATEWAY_MODE: "allowlisted" }),
    ).toBe("allowlisted");
    expect(monetizationGatewayMode({ MONETIZATION_GATEWAY_MODE: "live" })).toBe(
      "allowlisted",
    );
    expect(requiresPaymentContext({})).toBe(false);
    expect(
      requiresPaymentContext({ MONETIZATION_GATEWAY_MODE: "allowlisted" }),
    ).toBe(true);
    expect(isPlausiblePaymentContextJwt("x")).toBe(false);
    expect(isPlausiblePaymentContextJwt("gateway-signed.jwt")).toBe(false);
    expect(isPlausiblePaymentContextJwt("a.b.c")).toBe(true);
    expect(
      isPlausiblePaymentContextJwt("eyJhbGciOiJFZERTQSJ9.payload.sig"),
    ).toBe(true);
  });

  it("labels gateway context as allowlisted when mode is set", async () => {
    const inbound = new Request("https://worker.test/v1/invocations", {
      method: "POST",
      headers: { "PAYMENT-CONTEXT": "signed.jwt" },
      body: "{}",
    });
    const originRequest = await buildOriginRequest(
      inbound,
      {
        ORIGIN_BASE_URL: "https://origin.test",
        ORIGIN_AUTH_SECRET: "real-secret",
        MONETIZATION_GATEWAY_MODE: "allowlisted",
      },
      "req-mg",
    );
    expect(originRequest!.headers.get(EDGE_GATEWAY_HEADER)).toBe("allowlisted");
  });
});
