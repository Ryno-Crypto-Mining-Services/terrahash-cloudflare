import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

describe("edge gateway", () => {
  it("reports Worker health without claiming backend readiness", async () => {
    const response = await SELF.fetch("https://worker.test/healthz", {
      headers: { "X-Request-ID": "caller-controlled" },
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "ok" });
    expect(response.headers.get("X-Request-ID")).not.toBe("caller-controlled");
    expect(response.headers.get("X-Request-ID")).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });

  it("returns independent server-generated correlation IDs", async () => {
    const first = await SELF.fetch("https://worker.test/healthz");
    const second = await SELF.fetch("https://worker.test/healthz");

    expect(first.headers.get("X-Request-ID")).not.toBe(
      second.headers.get("X-Request-ID"),
    );
  });

  it("rejects unsupported health methods", async () => {
    const response = await SELF.fetch("https://worker.test/healthz", {
      method: "POST",
    });

    expect(response.status).toBe(405);
    expect(response.headers.get("Allow")).toBe("GET");
    expect(response.headers.get("X-Request-ID")).toBeTruthy();
  });

  it("serves only the explicitly routed harmless demo asset", async () => {
    const response = await SELF.fetch("https://worker.test/demo.json");

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe(
      "application/json; charset=utf-8",
    );
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(await response.json()).toMatchObject({
      status: "example-only",
      private_routes_enabled: false,
    });
  });

  it.each(["/", "/unknown", "/.well-known/agent-card.json"])(
    "denies unconfigured path %s",
    async (path) => {
      const response = await SELF.fetch(`https://worker.test${path}`);
      expect(response.status).toBe(404);
      expect(response.headers.get("X-Request-ID")).toBeTruthy();
    },
  );

  it("does not grant access to static assets for unsupported methods", async () => {
    const response = await SELF.fetch("https://worker.test/demo.json", {
      method: "OPTIONS",
    });

    expect(response.status).toBe(405);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });

  it("keeps invoke proxy default-deny when ORIGIN_BASE_URL is unset", async () => {
    const response = await SELF.fetch("https://worker.test/v1/invocations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });

    expect(response.status).toBe(404);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });
});
