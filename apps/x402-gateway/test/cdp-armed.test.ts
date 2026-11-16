import { SELF } from "cloudflare:test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resetPaidAppCacheForTests } from "../src/cdp";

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

  it("returns 402 (not 500) for unpaid paid-ping", async () => {
    const response = await SELF.fetch("https://worker.test/v1/paid/ping");
    expect(response.status).toBe(402);
    expect(response.headers.get("X-Request-ID")).toBeTruthy();
    expect(response.headers.get("Access-Control-Allow-Origin")).toBeNull();
    // Fail closed: unpaid must not receive settled paid content.
    const bodyText = await response.text();
    expect(bodyText).not.toMatch(/Payment verified and settled/i);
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
