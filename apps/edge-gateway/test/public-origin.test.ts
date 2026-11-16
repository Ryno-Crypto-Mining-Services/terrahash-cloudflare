import { SELF } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * S7 public-origin posture: allowlisted MG mode + public-edge principal.
 * Runs in the vitest "public-origin" project with ORIGIN configured.
 */
describe("controlled public origin (S7)", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("rejects unauthenticated public invoke without PAYMENT-CONTEXT", async () => {
    const response = await SELF.fetch("https://worker.test/v1/invocations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        request_id: "req-s7-unauth",
        agent_id: "profitability-advisor",
        inputs: {},
      }),
    });

    expect(response.status).toBe(402);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("forwards with public-edge principal when PAYMENT-CONTEXT is a compact JWT", async () => {
    const paymentJwt = "eyJhbGciOiJFZERTQSJ9.payload.sig";
    fetchMock.mockImplementation(async (input: Request) => {
      expect(input.headers.get("X-Autopilot-Origin-Auth")).toBe(
        "test-origin-secret",
      );
      expect(input.headers.get("X-Autopilot-Principal-Id")).toBe("public-edge");
      expect(input.headers.get("X-Autopilot-Tenant-Id")).toBe("local");
      expect(input.headers.get("PAYMENT-CONTEXT")).toBe(paymentJwt);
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
        "PAYMENT-CONTEXT": paymentJwt,
        "X-Autopilot-Principal-Id": "attacker",
      },
      body: JSON.stringify({
        request_id: "req-s7-paid",
        agent_id: "profitability-advisor",
        inputs: {},
      }),
    });

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
