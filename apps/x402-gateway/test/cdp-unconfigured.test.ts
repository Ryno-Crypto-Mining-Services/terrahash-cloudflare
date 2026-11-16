import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

describe("x402 gateway Worker (cdp mode without secrets)", () => {
  it("reports settle mode cdp but path_b_armed false without secrets", async () => {
    const response = await SELF.fetch("https://worker.test/healthz");
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      x402_settle_mode: string;
      path_b_armed: boolean;
      cdp_credentials_present: boolean;
      monetization_gateway_mode: string;
    };
    expect(body.x402_settle_mode).toBe("cdp");
    expect(body.path_b_armed).toBe(false);
    expect(body.cdp_credentials_present).toBe(false);
    expect(body.monetization_gateway_mode).toBe("stub");
  });

  it("returns 503 on paid ping when secrets are missing", async () => {
    const response = await SELF.fetch("https://worker.test/v1/paid/ping");
    expect(response.status).toBe(503);
    const body = (await response.json()) as { error: string };
    expect(body.error).toBe("cdp_not_configured");
    expect(response.headers.get("X-Request-ID")).toBeTruthy();
    expect(response.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });

  it("keeps payments and invocations closed", async () => {
    const payments = await SELF.fetch("https://worker.test/payments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    const invocations = await SELF.fetch("https://worker.test/v1/invocations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    expect(payments.status).toBe(404);
    expect(invocations.status).toBe(404);
  });
});
