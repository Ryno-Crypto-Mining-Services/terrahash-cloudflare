/**
 * Workers-runtime coverage for the installed facilitator error wrapper.
 * The inner fetch is local. This does not call Coinbase.
 */

import { SELF } from "cloudflare:test";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  decodePaymentRequiredHeader,
  encodePaymentSignatureHeader,
} from "@x402/core/http";
import { setCdpFacilitatorInnerFetchForTests } from "../src/cdp-facilitator-error";
import { resetSessionCdpServerCacheForTests } from "../src/cdp-session-gate";
import { resetKeycloakClientCacheForTests } from "../src/index";

const TOKEN_URL =
  "http://keycloak.localhost:9/realms/mcp-gateway/protocol/openid-connect/token";
const VERIFY_URL = "https://api.cdp.coinbase.com/platform/v2/x402/verify";
const SETTLE_URL = "https://api.cdp.coinbase.com/platform/v2/x402/settle";
const SUPPORTED_URL = "https://api.cdp.coinbase.com/platform/v2/x402/supported";
const PAYER = "0x0000000000000000000000000000000000000001";
const SIGNATURE = `0x${"ab".repeat(70)}`;
const BASE64_PAYMENT = `${"A".repeat(48)}=`;

const CDP_ERROR = {
  errorType: "invalid_request",
  errorMessage: `schema rejected the payload ${BASE64_PAYMENT}`,
  signature: SIGNATURE,
  paymentPayload: { payload: { signature: "payload-secret-must-not-log" } },
};

type Mode = "verify-error" | "settle-error";

function jsonResponse(
  status: number,
  value: unknown,
  extra?: HeadersInit,
): Response {
  const body = JSON.stringify(value);
  const headers = new Headers(extra);
  headers.set("content-type", "application/json");
  headers.set(
    "content-length",
    String(new TextEncoder().encode(body).byteLength),
  );
  return new Response(body, { status, headers });
}

describe("installed facilitator error wrapper", () => {
  const lines: string[] = [];
  let mode: Mode = "verify-error";
  let urls: string[] = [];
  const installedFetch = globalThis.fetch;

  beforeAll(() => {
    vi.spyOn(console, "error").mockImplementation((message?: unknown) => {
      lines.push(String(message));
    });
    setCdpFacilitatorInnerFetchForTests(async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      urls.push(url);
      if (url === TOKEN_URL || url.startsWith("http://keycloak.localhost:9/")) {
        return jsonResponse(200, {
          access_token: "test-kc-access-token",
          expires_in: 300,
          token_type: "Bearer",
        });
      }
      if (
        url === SUPPORTED_URL ||
        url.includes("/platform/v2/x402/supported")
      ) {
        return jsonResponse(200, {
          kinds: [{ x402Version: 2, scheme: "exact", network: "eip155:84532" }],
          extensions: [],
          signers: {},
        });
      }
      if (url === VERIFY_URL) {
        if (mode === "verify-error") {
          return jsonResponse(400, CDP_ERROR);
        }
        return jsonResponse(200, { isValid: true, payer: PAYER });
      }
      if (url === SETTLE_URL) {
        return jsonResponse(400, CDP_ERROR);
      }
      if (url.includes("/registry/btc-insights")) {
        const headers = new Headers(init?.headers);
        const mcpMethod = headers.get("Mcp-Method") ?? "";
        const httpMethod = (init?.method ?? "POST").toUpperCase();
        if (httpMethod === "DELETE") {
          return new Response(null, { status: 200 });
        }
        if (mcpMethod === "initialize") {
          return jsonResponse(
            200,
            { jsonrpc: "2.0", id: "x402-mcp-init", result: { ok: true } },
            { "mcp-session-id": "test-mcp-session" },
          );
        }
        if (mcpMethod === "notifications/initialized") {
          return new Response(null, { status: 202 });
        }
        return jsonResponse(200, {
          jsonrpc: "2.0",
          id: 1,
          result: { ok: true },
        });
      }
      return jsonResponse(599, {
        errorType: "unmocked",
        errorMessage: "local test rejected an unexpected host",
      });
    });
    expect(globalThis.fetch).toBe(installedFetch);
  });

  beforeEach(() => {
    lines.length = 0;
    urls = [];
    resetKeycloakClientCacheForTests();
    resetSessionCdpServerCacheForTests();
  });

  afterAll(() => {
    vi.restoreAllMocks();
    resetKeycloakClientCacheForTests();
    resetSessionCdpServerCacheForTests();
  });

  async function paidRequest(nonce: string): Promise<Response> {
    const challenge = await SELF.fetch(
      "https://worker.test/v1/paid/mcp/btc-insights",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "get_network_overview", arguments: {} },
        }),
      },
    );
    expect(challenge.status).toBe(402);
    const header =
      challenge.headers.get("PAYMENT-REQUIRED") ||
      challenge.headers.get("payment-required");
    const decoded = decodePaymentRequiredHeader(header!);
    const accepted = (decoded.accepts as Array<Record<string, unknown>>)[0]!;
    const payload = {
      x402Version: 2,
      resource: decoded.resource,
      extensions: decoded.extensions,
      accepted,
      payload: {
        signature: "0x",
        authorization: {
          from: PAYER,
          to: accepted.payTo,
          value: accepted.amount,
          validAfter: "0",
          validBefore: "9999999999",
          nonce,
        },
      },
    };
    return SELF.fetch("https://worker.test/v1/paid/mcp/btc-insights", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "Mcp-Method": "tools/call",
        "PAYMENT-SIGNATURE": encodePaymentSignatureHeader(payload as never),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "get_network_overview", arguments: {} },
      }),
    });
  }

  function facilitatorLines(): string[] {
    return lines.filter((line) =>
      line.includes("event=facilitator_http_error"),
    );
  }

  it("logs one redacted verify error and still fails closed", async () => {
    mode = "verify-error";
    const paid = await paidRequest("0xverifyerr01");
    expect(paid.status).toBe(503);
    const body = await paid.json();
    expect(body).toEqual({
      error: "payment_unavailable",
      message: "Payment path is not available.",
    });
    const logged = facilitatorLines();
    expect(logged).toHaveLength(1);
    expect(logged[0]).toContain("phase=verify");
    expect(logged[0]).toContain("status=400");
    expect(logged[0]).toContain("invalid_request");
    expect(logged[0]).not.toContain(SIGNATURE);
    expect(logged[0]).not.toContain(BASE64_PAYMENT);
    expect(logged[0]).not.toContain("payload-secret-must-not-log");
    expect(urls).toContain(VERIFY_URL);
    expect(urls).not.toContain(SETTLE_URL);
  });

  it("logs one redacted settle error and still fails closed", async () => {
    mode = "settle-error";
    const paid = await paidRequest("0xsettleerr01");
    expect(paid.status).toBe(503);
    expect(await paid.json()).toMatchObject({ error: "payment_unavailable" });
    const logged = facilitatorLines();
    expect(logged).toHaveLength(1);
    expect(logged[0]).toContain("phase=settle");
    expect(logged[0]).toContain("status=400");
    expect(logged[0]).not.toContain(SIGNATURE);
    expect(logged[0]).not.toContain(BASE64_PAYMENT);
    expect(urls).toContain(VERIFY_URL);
    expect(urls).toContain(SETTLE_URL);
  });
});
