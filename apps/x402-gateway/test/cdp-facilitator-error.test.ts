import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cdpFacilitatorLoggingFetch,
  cdpFacilitatorPhase,
  formatCdpFacilitatorErrorBody,
} from "../src/cdp-facilitator-error";

const VERIFY_URL = "https://api.cdp.coinbase.com/platform/v2/x402/verify";
const SETTLE_URL = "https://api.cdp.coinbase.com/platform/v2/x402/settle";
const BASE64_PAYMENT = "A".repeat(24) + "BCDE" + "F".repeat(16) + "==";

const CDP_ERROR = {
  errorType: "invalid_request",
  errorMessage:
    "'paymentPayload' is invalid: must match one of [x402V2PaymentPayload, x402V1PaymentPayload]. x402V1PaymentPayload requires 'scheme'",
  errorLink:
    "https://docs.cdp.coinbase.com/api-reference/v2/errors#invalid-request",
};

function jsonResponse(status: number, value: unknown): Response {
  const body = JSON.stringify(value);
  return new Response(body, {
    status,
    headers: {
      "content-type": "application/json",
      "content-length": String(new TextEncoder().encode(body).byteLength),
    },
  });
}

describe("CDP facilitator error logs", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("recognizes only the pinned facilitator verify and settle paths", () => {
    expect(cdpFacilitatorPhase(VERIFY_URL)).toBe("verify");
    expect(cdpFacilitatorPhase(`${SETTLE_URL}/`)).toBe("settle");
    expect(
      cdpFacilitatorPhase(
        "https://api.cdp.coinbase.com/platform/v2/x402/supported",
      ),
    ).toBeNull();
    expect(
      cdpFacilitatorPhase("https://mcp-gateway.rynocrypto.com/registry/verify"),
    ).toBeNull();
    expect(
      cdpFacilitatorPhase(
        "https://origin.api.rynocrypto.com/platform/v2/x402/verify",
      ),
    ).toBeNull();
    expect(
      cdpFacilitatorPhase(
        "http://api.cdp.coinbase.com/platform/v2/x402/verify",
      ),
    ).toBeNull();
    expect(
      cdpFacilitatorPhase(
        "https://api.cdp.coinbase.com.evil/platform/v2/x402/verify",
      ),
    ).toBeNull();
    const withUserInfo = new URL(VERIFY_URL);
    withUserInfo.username = "caller";
    expect(cdpFacilitatorPhase(withUserInfo.href)).toBeNull();
    expect(cdpFacilitatorPhase(`${VERIFY_URL}?echo=1`)).toBeNull();
  });

  it("keeps the CDP error text and drops signatures, tokens, and payloads", () => {
    const signature = `0x${"ab".repeat(70)}`;
    const formatted = formatCdpFacilitatorErrorBody(
      JSON.stringify({
        ...CDP_ERROR,
        errorMessage: `${CDP_ERROR.errorMessage} ${BASE64_PAYMENT}`,
        signature,
        access_token: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.signature",
        paymentPayload: {
          payload: { signature: "request-signature-must-not-appear" },
          authorization: { nonce: "nonce-must-not-appear" },
        },
      }),
    );
    expect(formatted).toContain(CDP_ERROR.errorType);
    expect(formatted).toContain("x402V2PaymentPayload");
    expect(formatted).toContain(CDP_ERROR.errorLink);
    expect(formatted).not.toContain(signature);
    expect(formatted).not.toContain(BASE64_PAYMENT);
    expect(formatted).not.toContain("eyJhbGciOiJIUzI1NiJ9");
    expect(formatted).not.toContain("request-signature-must-not-appear");
    expect(formatted).not.toContain("nonce-must-not-appear");
    expect(formatted).not.toContain('"paymentPayload"');
    expect(formatted).not.toContain("access_token");
    expect(formatted).not.toContain('"signature"');
  });

  it("omits unstructured bodies instead of persisting them", () => {
    const formatted = formatCdpFacilitatorErrorBody(
      `upstream said ${BASE64_PAYMENT}`,
    );
    expect(formatted).toBe("omitted_unstructured");
    expect(formatted).not.toContain(BASE64_PAYMENT);
  });

  it("logs pinned verify and settle errors, not the request or other hosts", async () => {
    const lines: string[] = [];
    vi.spyOn(console, "error").mockImplementation((message?: unknown) => {
      lines.push(String(message));
    });
    const requestMarker = "REQUEST-BODY-SECRET-do-not-log";
    const signature = `0x${"cd".repeat(66)}`;
    const verifyBody = {
      ...CDP_ERROR,
      signature,
      paymentPayload: { payload: { signature: requestMarker } },
    };
    const fetchImpl = async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === `${VERIFY_URL}?ok=1`) {
        return jsonResponse(200, { isValid: true });
      }
      if (url === VERIFY_URL) {
        return jsonResponse(400, verifyBody);
      }
      if (url === SETTLE_URL) {
        return jsonResponse(400, CDP_ERROR);
      }
      if (url === "https://origin.api.rynocrypto.com/platform/v2/x402/verify") {
        return jsonResponse(400, { errorMessage: "upstream-secret" });
      }
      return new Response("upstream-secret", { status: 500 });
    };
    const wrapped = cdpFacilitatorLoggingFetch(fetchImpl);
    const verify = await wrapped(VERIFY_URL, {
      method: "POST",
      body: JSON.stringify({ paymentPayload: { signature: requestMarker } }),
    });
    expect(verify.status).toBe(400);
    expect(await verify.json()).toEqual(verifyBody);
    const settle = await wrapped(SETTLE_URL, {
      method: "POST",
      body: requestMarker,
    });
    expect(settle.status).toBe(400);
    const otherHost = await wrapped(
      "https://origin.api.rynocrypto.com/platform/v2/x402/verify",
      { method: "POST", body: requestMarker },
    );
    expect(otherHost.status).toBe(400);
    const other = await wrapped("https://example.com/registry/verify", {
      method: "POST",
      body: requestMarker,
    });
    expect(other.status).toBe(500);
    const ok = await wrapped(`${VERIFY_URL}?ok=1`, {
      method: "POST",
      body: requestMarker,
    });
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

  it("does not read a body that declares itself too large", async () => {
    const lines: string[] = [];
    vi.spyOn(console, "error").mockImplementation((message?: unknown) => {
      lines.push(String(message));
    });
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new TextEncoder().encode("oversized-secret"));
        controller.close();
      },
    });
    const response = new Response(stream, {
      status: 400,
      headers: { "content-length": "999999" },
    });
    const wrapped = cdpFacilitatorLoggingFetch(async () => response);
    const out = await wrapped(VERIFY_URL, { method: "POST" });
    expect(out.status).toBe(400);
    expect(out.headers.get("content-length")).toBe("999999");
    expect(lines).toEqual([
      "[x402-cdp] event=facilitator_http_error phase=verify status=400 body=omitted_oversized",
    ]);
    expect(lines[0]).not.toContain("oversized-secret");
  });

  it("skips a body with no declared length and leaves it readable", async () => {
    const lines: string[] = [];
    vi.spyOn(console, "error").mockImplementation((message?: unknown) => {
      lines.push(String(message));
    });
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("chunked-secret"));
        controller.close();
      },
    });
    const response = new Response(stream, { status: 400 });
    const wrapped = cdpFacilitatorLoggingFetch(async () => response);
    const out = await wrapped(VERIFY_URL, { method: "POST" });
    expect(await out.text()).toBe("chunked-secret");
    expect(lines).toEqual([
      "[x402-cdp] event=facilitator_http_error phase=verify status=400 body=omitted_incomplete",
    ]);
  });

  it("stops waiting when a declared body does not arrive", async () => {
    const lines: string[] = [];
    vi.spyOn(console, "error").mockImplementation((message?: unknown) => {
      lines.push(String(message));
    });
    const stream = new ReadableStream<Uint8Array>({
      pull() {
        return new Promise(() => undefined);
      },
    });
    const response = new Response(stream, {
      status: 400,
      headers: { "content-length": "12" },
    });
    const wrapped = cdpFacilitatorLoggingFetch(async () => response);
    const started = Date.now();
    const out = await wrapped(VERIFY_URL, { method: "POST" });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(out.status).toBe(400);
    expect(lines).toEqual([
      "[x402-cdp] event=facilitator_http_error phase=verify status=400 body=omitted_incomplete",
    ]);
  });
});
