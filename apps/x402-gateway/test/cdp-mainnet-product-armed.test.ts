import { SELF } from "cloudflare:test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resetPaidAppCacheForTests } from "../src/cdp";
import { DEFAULT_PRODUCT_PRICE, PAID_PRODUCT_PATH } from "../src/env";

const CDP_SUPPORTED = {
  kinds: [
    {
      x402Version: 2,
      scheme: "exact",
      network: "eip155:8453",
    },
  ],
  extensions: [] as string[],
  signers: {} as Record<string, string[]>,
};

function decodePaymentRequired(header: string | null): Record<string, unknown> {
  expect(header).toBeTruthy();
  const json = atob(header as string);
  return JSON.parse(json) as Record<string, unknown>;
}

describe("x402 gateway Worker (mainnet product armed, unpaid 402)", () => {
  const originalFetch = globalThis.fetch;

  beforeAll(() => {
    resetPaidAppCacheForTests();
    globalThis.fetch = (async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.includes("/platform/v2/x402/supported")) {
        return Response.json(CDP_SUPPORTED);
      }
      if (
        url.includes("/platform/v2/x402/verify") ||
        url.includes("/platform/v2/x402/settle")
      ) {
        return new Response("unexpected facilitator call on unpaid request", {
          status: 500,
        });
      }
      return originalFetch(input, init);
    }) as typeof fetch;
  });

  afterAll(() => {
    globalThis.fetch = originalFetch;
    resetPaidAppCacheForTests();
  });

  it("returns unpaid 402 for GET /v1/paid/insights/network-overview on eip155:8453", async () => {
    const response = await SELF.fetch(
      `https://worker.test${PAID_PRODUCT_PATH}`,
    );
    expect(response.status).toBe(402);
    expect(response.headers.get("X-Request-ID")).toBeTruthy();

    const paymentRequired =
      response.headers.get("PAYMENT-REQUIRED") ||
      response.headers.get("payment-required");
    const decoded = decodePaymentRequired(paymentRequired);
    expect(
      decoded.x402Version === 2 || decoded.x402Version === "2",
    ).toBeTruthy();
    expect(JSON.stringify(decoded)).toContain("eip155:8453");
    // Exact money encoding varies by middleware; product price stays $0.01.
    expect(DEFAULT_PRODUCT_PRICE).toBe("$0.01");
    expect(JSON.stringify(decoded)).toMatch(/0\.01|10000/);
  });

  it("keeps unpaid ping 402 on mainnet when product is also open", async () => {
    const response = await SELF.fetch("https://worker.test/v1/paid/ping");
    expect(response.status).toBe(402);
    const paymentRequired =
      response.headers.get("PAYMENT-REQUIRED") ||
      response.headers.get("payment-required");
    expect(paymentRequired).toBeTruthy();
    const decoded = decodePaymentRequired(paymentRequired);
    expect(JSON.stringify(decoded)).not.toContain('"bazaar"');
  });

  it("404s paid paths on workers.dev while the product route stays discoverable elsewhere", async () => {
    const hidden = await SELF.fetch(
      "https://terrahash-x402-gateway-production.elvis-nuno.workers.dev/v1/paid/insights/network-overview",
    );
    expect(hidden.status).toBe(404);
    expect(hidden.headers.get("PAYMENT-REQUIRED")).toBeNull();

    const product = await SELF.fetch(
      `https://x402.rynocrypto.com${PAID_PRODUCT_PATH}`,
    );
    expect(product.status).toBe(402);
    const paymentRequired =
      product.headers.get("PAYMENT-REQUIRED") ||
      product.headers.get("payment-required");
    expect(JSON.stringify(decodePaymentRequired(paymentRequired))).toContain(
      '"bazaar"',
    );
  });
});
