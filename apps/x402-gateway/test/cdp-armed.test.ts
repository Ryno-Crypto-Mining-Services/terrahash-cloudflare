import { SELF } from "cloudflare:test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resetPaidAppCacheForTests } from "../src/cdp";
import { PAID_PING_DESCRIPTION } from "../src/discovery";

const CDP_SUPPORTED = {
  kinds: [
    {
      x402Version: 2,
      scheme: "exact",
      network: "eip155:84532",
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

describe("x402 gateway Worker (cdp armed, mocked facilitator supported)", () => {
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
      // Unpaid path must not reach verify/settle; fail closed if it does.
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

  it("returns 402 (not 500) for unpaid paid-ping with bazaar metadata", async () => {
    const response = await SELF.fetch("https://worker.test/v1/paid/ping");
    expect(response.status).toBe(402);
    expect(response.headers.get("X-Request-ID")).toBeTruthy();
    expect(response.headers.get("Access-Control-Allow-Origin")).toBeNull();
    const bodyText = await response.text();
    expect(bodyText).not.toMatch(/Payment verified and settled/i);

    const paymentRequired =
      response.headers.get("PAYMENT-REQUIRED") ||
      response.headers.get("payment-required");
    const decoded = decodePaymentRequired(paymentRequired);
    expect(
      decoded.x402Version === 2 || decoded.x402Version === "2",
    ).toBeTruthy();
    const extensions = decoded.extensions as
      { bazaar?: { info?: unknown; schema?: unknown } } | undefined;
    expect(extensions?.bazaar?.info).toBeTruthy();
    expect(extensions?.bazaar?.schema).toBeTruthy();
    const accepts = decoded.accepts as
      Array<{ description?: string }> | undefined;
    if (Array.isArray(accepts) && accepts[0]?.description) {
      expect(accepts[0].description).toContain("TerraHash");
    } else {
      // Some middleware versions put description on the resource envelope.
      expect(JSON.stringify(decoded)).toContain(
        PAID_PING_DESCRIPTION.slice(0, 24),
      );
    }
  });

  it("keeps proposed product fail-closed without settle registration", async () => {
    const response = await SELF.fetch(
      "https://worker.test/v1/paid/insights/network-overview",
    );
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.status).toBe(503);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.error).toBe("upstream_unavailable");
    expect(body.resource).toBe("btc.network_overview");
    expect(response.headers.get("PAYMENT-REQUIRED")).toBeNull();
    expect(response.headers.get("payment-required")).toBeNull();
  });

  it("keeps health free without credential booleans", async () => {
    const response = await SELF.fetch("https://worker.test/healthz");
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.x402_settle_mode).toBe("cdp");
    expect(body).not.toHaveProperty("path_b_armed");
    expect(body).not.toHaveProperty("cdp_credentials_present");
  });
});
