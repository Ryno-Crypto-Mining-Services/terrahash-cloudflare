import { SELF } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Runs only in the vitest "proxy" project where miniflare bindings set
 * ORIGIN_BASE_URL + ORIGIN_AUTH_SECRET. Outbound fetch is mocked in-isolate;
 * the mock factory runs during the Worker request so Response I/O is local.
 */
describe("authenticated origin proxy", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("forwards allowlisted invokes with origin auth and stripped identity", async () => {
    fetchMock.mockImplementation(async (input: Request) => {
      expect(input).toBeInstanceOf(Request);
      expect(input.url).toBe("https://origin.test/v1/invocations");
      expect(input.headers.get("X-Autopilot-Origin-Auth")).toBe(
        "test-origin-secret",
      );
      expect(input.headers.get("X-Autopilot-Tenant-Id")).toBe("local");
      expect(input.headers.get("Authorization")).toBeNull();
      expect(input.headers.get("PAYMENT-CONTEXT")).toBe("gateway-signed.jwt");
      return new Response(
        JSON.stringify({ status: "ok", service: "nexus-api" }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      );
    });

    const response = await SELF.fetch("https://worker.test/v1/invocations", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Autopilot-Origin-Auth": "forged-by-client",
        "X-Autopilot-Tenant-Id": "attacker",
        Authorization: "Bearer stolen",
        "PAYMENT-CONTEXT": "gateway-signed.jwt",
      },
      body: JSON.stringify({
        request_id: "req-proxy-1",
        agent_id: "profitability-advisor",
        inputs: {},
      }),
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      status: "ok",
      service: "nexus-api",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not proxy non-allowlisted paths even when origin is configured", async () => {
    const response = await SELF.fetch("https://worker.test/secret");
    expect(response.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns 413 without forwarding an oversized request body", async () => {
    const response = await SELF.fetch("https://worker.test/v1/invocations", {
      method: "POST",
      body: "x".repeat(1_048_577),
    });

    expect(response.status).toBe(413);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not forward upstream Access Set-Cookie to the client", async () => {
    fetchMock.mockImplementation(async () => {
      return new Response(JSON.stringify({ status: "ok" }), {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "Set-Cookie": "CF_Authorization=x; Path=/; HttpOnly",
          "Cf-Access-Jwt-Assertion": "should-not-leak",
        },
      });
    });

    const response = await SELF.fetch("https://worker.test/v1/invocations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("Set-Cookie")).toBeNull();
    expect(response.headers.get("Cf-Access-Jwt-Assertion")).toBeNull();
    expect(response.headers.get("Content-Type")).toBe("application/json");
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
  });

  it("preserves bodyless upstream responses", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));

    const response = await SELF.fetch("https://worker.test/v1/invocations");

    expect(response.status).toBe(204);
    expect(response.body).toBeNull();
  });

  it("passes through upstream response bodies without buffering", async () => {
    const arrayBuffer = vi.fn();
    fetchMock.mockImplementation(async () => {
      const upstream = new Response("streamed");
      const readArrayBuffer = upstream.arrayBuffer.bind(upstream);
      upstream.arrayBuffer = () => {
        arrayBuffer();
        return readArrayBuffer();
      };
      return upstream;
    });

    const response = await SELF.fetch("https://worker.test/v1/invocations");

    expect(arrayBuffer).not.toHaveBeenCalled();
    expect(await response.text()).toBe("streamed");
  });
});
