import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

describe("x402 gateway Worker (cdp mode without secrets)", () => {
  it("reports settle mode without credential/arming booleans", async () => {
    const response = await SELF.fetch("https://worker.test/healthz");
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toEqual({
      status: "ok",
      service: "x402-gateway",
      monetization_gateway_mode: "stub",
      x402_settle_mode: "cdp",
      worker_version: "vitest-cdp-unconfigured-worker-version",
    });
    expect(response.headers.get("X-TerraHash-Worker-Version")).toBe(
      "vitest-cdp-unconfigured-worker-version",
    );
    expect(response.headers.get("X-TerraHash-Worker-Version-Tag")).toBe(
      "vitest-cdp-unconfigured",
    );
    expect(body).not.toHaveProperty("path_b_armed");
    expect(body).not.toHaveProperty("cdp_credentials_present");
  });

  it("returns generic 503 on paid ping when secrets are missing", async () => {
    const response = await SELF.fetch("https://worker.test/v1/paid/ping");
    expect(response.status).toBe(503);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.error).toBe("service_unavailable");
    expect(body).not.toHaveProperty("detail");
    expect(JSON.stringify(body)).not.toMatch(/CDP_|PAY_TO/);
    expect(response.headers.get("X-Request-ID")).toBeTruthy();
    expect(response.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });

  it("keeps proposed product fail-closed without payment headers", async () => {
    const response = await SELF.fetch(
      "https://worker.test/v1/paid/insights/network-overview",
    );
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.status).toBe(503);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.error).toBe("upstream_unavailable");
    expect(response.headers.get("PAYMENT-REQUIRED")).toBeNull();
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
