import { describe, expect, it } from "vitest";
import {
  isPaidGatewayPath,
  isWorkersDevHostname,
  paidRouteBlockedFor,
} from "../src/paid-host";

const PRODUCTION_DEV =
  "https://terrahash-x402-gateway-production.elvis-nuno.workers.dev";

describe("workers.dev paid-route gate", () => {
  it("matches workers.dev hosts and not lookalikes", () => {
    expect(
      isWorkersDevHostname(
        "terrahash-x402-gateway-production.elvis-nuno.workers.dev",
      ),
    ).toBe(true);
    expect(isWorkersDevHostname("Workers.Dev")).toBe(true);
    expect(isWorkersDevHostname("foo.workers.dev.")).toBe(true);
    expect(isWorkersDevHostname("preview.example.workers.dev")).toBe(true);
    expect(isWorkersDevHostname("x402.rynocrypto.com")).toBe(false);
    expect(isWorkersDevHostname("worker.test")).toBe(false);
    expect(isWorkersDevHostname("notworkers.dev")).toBe(false);
    expect(isWorkersDevHostname("workers.dev.example")).toBe(false);
    expect(isWorkersDevHostname("evil.com")).toBe(false);
  });

  it("matches paid paths including a trailing slash and one decoding", () => {
    expect(isPaidGatewayPath("/v1/paid/ping")).toBe(true);
    expect(isPaidGatewayPath("/v1/paid/ping/")).toBe(true);
    expect(isPaidGatewayPath("/v1/paid")).toBe(true);
    expect(isPaidGatewayPath("/v1/paid/mcp/btc-insights")).toBe(true);
    expect(isPaidGatewayPath("/v1/paid/insights/network-overview")).toBe(true);
    expect(isPaidGatewayPath("/v1/paid%2Fping")).toBe(true);
    expect(isPaidGatewayPath("/V1/PAID/mcp/btc-insights")).toBe(true);
    expect(isPaidGatewayPath("/healthz")).toBe(false);
    expect(isPaidGatewayPath("/v1/paid-other")).toBe(false);
    expect(isPaidGatewayPath("/v1/payments")).toBe(false);
  });

  it("blocks paid routes on a workers.dev URL and leaves health free", () => {
    expect(paidRouteBlockedFor(`${PRODUCTION_DEV}/v1/paid/ping`, null)).toBe(
      true,
    );
    expect(
      paidRouteBlockedFor(`${PRODUCTION_DEV}/V1/PAID/mcp/btc-insights`, null),
    ).toBe(true);
    expect(
      paidRouteBlockedFor(`${PRODUCTION_DEV}/v1/paid/mcp/btc-insights`, null),
    ).toBe(true);
    expect(paidRouteBlockedFor(`${PRODUCTION_DEV}/healthz`, null)).toBe(false);
    expect(
      paidRouteBlockedFor("https://x402.rynocrypto.com/v1/paid/ping", null),
    ).toBe(false);
    expect(paidRouteBlockedFor("https://worker.test/v1/paid/ping", null)).toBe(
      false,
    );
    expect(
      paidRouteBlockedFor("https://notworkers.dev/v1/paid/ping", null),
    ).toBe(false);
  });

  it("blocks when the Host header is workers.dev even if the URL is not", () => {
    expect(
      paidRouteBlockedFor(
        "https://x402.rynocrypto.com/v1/paid/ping",
        "terrahash-x402-gateway-production.elvis-nuno.workers.dev",
      ),
    ).toBe(true);
    expect(
      paidRouteBlockedFor(
        "https://x402.rynocrypto.com/healthz",
        "foo.workers.dev",
      ),
    ).toBe(false);
    expect(
      paidRouteBlockedFor(
        `${PRODUCTION_DEV}/v1/paid/ping`,
        "x402.rynocrypto.com",
      ),
    ).toBe(true);
  });
});
