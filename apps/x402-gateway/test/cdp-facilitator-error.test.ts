import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cdpFacilitatorLoggingFetch,
  cdpFacilitatorPhase,
  formatCdpFacilitatorErrorBody,
} from "../src/cdp-facilitator-error";

const CDP_ERROR = {
  errorType: "invalid_request",
  errorMessage:
    "'paymentPayload' is invalid: must match one of [x402V2PaymentPayload, x402V1PaymentPayload]. x402V1PaymentPayload requires 'scheme'",
  errorLink:
    "https://docs.cdp.coinbase.com/api-reference/v2/errors#invalid-request",
};

describe("CDP facilitator error logs", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("recognizes only facilitator verify and settle paths", () => {
    expect(
      cdpFacilitatorPhase(
        "https://api.cdp.coinbase.com/platform/v2/x402/verify",
      ),
    ).toBe("verify");
    expect(
      cdpFacilitatorPhase(
        "https://api.cdp.coinbase.com/platform/v2/x402/settle/",
      ),
    ).toBe("settle");
    expect(
      cdpFacilitatorPhase(
        "https://api.cdp.coinbase.com/platform/v2/x402/supported",
      ),
    ).toBeNull();
    expect(
      cdpFacilitatorPhase("https://mcp-gateway.rynocrypto.com/registry/verify"),
    ).toBeNull();
  });

  it("keeps the CDP error text and redacts signatures, tokens, and payloads", () => {
    const signature = `0x${"ab".repeat(70)}`;
    const body = JSON.stringify({
      ...CDP_ERROR,
      signature,
      access_token: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.signature",
      paymentPayload: {
        payload: { signature: "request-signature-must-not-appear" },
        authorization: { nonce: "nonce-must-not-appear" },
      },
    });
    const formatted = formatCdpFacilitatorErrorBody(body);
    expect(formatted).toContain(CDP_ERROR.errorType);
    expect(formatted).toContain("x402V2PaymentPayload");
    expect(formatted).toContain(CDP_ERROR.errorLink);
    expect(formatted).not.toContain(signature);
    expect(formatted).not.toContain("eyJhbGciOiJIUzI1NiJ9");
    expect(formatted).not.toContain("request-signature-must-not-appear");
    expect(formatted).not.toContain("nonce-must-not-appear");
    expect(formatted).toContain('"paymentPayload":"redacted"');
    expect(formatted).toContain('"signature":"redacted"');
  });

  it("logs verify and settle error status and body, not the request", async () => {
    const lines: string[] = [];
    vi.spyOn(console, "error").mockImplementation((message?: unknown) => {
      lines.push(String(message));
    });
    const requestMarker = "REQUEST-BODY-SECRET-do-not-log";
    const signature = `0x${"cd".repeat(66)}`;
    const fetchImpl = async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/x402/verify?ok=1")) {
        return new Response(JSON.stringify({ isValid: true }), { status: 200 });
      }
      if (url.endsWith("/x402/verify")) {
        return new Response(
          JSON.stringify({
            ...CDP_ERROR,
            signature,
            paymentPayload: { payload: { signature: requestMarker } },
          }),
          { status: 400, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith("/x402/settle")) {
        return new Response(JSON.stringify(CDP_ERROR), { status: 400 });
      }
      return new Response("upstream-secret", { status: 500 });
    };
    const wrapped = cdpFacilitatorLoggingFetch(fetchImpl);
    const verify = await wrapped(
      "https://api.cdp.coinbase.com/platform/v2/x402/verify",
      {
        method: "POST",
        body: JSON.stringify({ paymentPayload: { signature: requestMarker } }),
      },
    );
    expect(verify.status).toBe(400);
    const settle = await wrapped(
      "https://api.cdp.coinbase.com/platform/v2/x402/settle",
      { method: "POST", body: requestMarker },
    );
    expect(settle.status).toBe(400);
    const other = await wrapped("https://example.com/registry/verify", {
      method: "POST",
      body: requestMarker,
    });
    expect(other.status).toBe(500);
    const ok = await wrapped(
      "https://api.cdp.coinbase.com/platform/v2/x402/verify?ok=1",
      { method: "POST", body: requestMarker },
    );
    expect(ok.status).toBe(200);
    const supported = await wrapped(
      "https://api.cdp.coinbase.com/platform/v2/x402/supported",
      { method: "GET" },
    );
    expect(supported.status).toBe(500);

    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("phase=verify");
    expect(lines[0]).toContain("status=400");
    expect(lines[0]).toContain("invalid_request");
    expect(lines[1]).toContain("phase=settle");
    expect(lines[1]).toContain("status=400");
    for (const line of lines) {
      expect(line).not.toContain(requestMarker);
      expect(line).not.toContain(signature);
      expect(line).not.toContain("upstream-secret");
    }
  });
});
