import { SELF } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Runs in the vitest "paid-path" project where miniflare bindings set
 * MONETIZATION_GATEWAY_MODE=allowlisted plus origin proxy secrets.
 */
describe("allowlisted monetization paid path", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns 402 without PAYMENT-CONTEXT in allowlisted mode", async () => {
    const response = await SELF.fetch("https://worker.test/v1/invocations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        request_id: "req-unpaid",
        agent_id: "profitability-advisor",
        inputs: {},
      }),
    });

    expect(response.status).toBe(402);
    expect(await response.json()).toEqual({
      error: "payment_context_required",
      detail:
        "PAYMENT-CONTEXT is required when MONETIZATION_GATEWAY_MODE=allowlisted",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("forwards when PAYMENT-CONTEXT is present in allowlisted mode", async () => {
    fetchMock.mockImplementation(async (input: Request) => {
      expect(input.headers.get("PAYMENT-CONTEXT")).toBe("gateway-signed.jwt");
      expect(input.headers.get("X-Autopilot-Gateway-Context")).toBe(
        "allowlisted",
      );
      return new Response(JSON.stringify({ status: "complete" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const response = await SELF.fetch("https://worker.test/v1/invocations", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "PAYMENT-CONTEXT": "gateway-signed.jwt",
      },
      body: JSON.stringify({
        request_id: "req-paid",
        agent_id: "profitability-advisor",
        inputs: {},
      }),
    });

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
