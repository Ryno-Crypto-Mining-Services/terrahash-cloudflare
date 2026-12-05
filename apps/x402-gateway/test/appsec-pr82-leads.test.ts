/**
 * CISO AppSec leads for PR #82 (MCP session prime).
 * Lead 1: payment-context jti must not be reused across prime hops.
 * Lead 3: priming must key off JSON-RPC body.method when Mcp-Method absent.
 * Lead 2: one overall deadline + best-effort DELETE teardown.
 */

import { describe, expect, it } from "vitest";
import {
  SIGNED_PAYMENT_HEADER,
  createJtiReplayGuard,
  verifySignedPaymentHeader,
} from "../src/upstream/headers";
import { RegistryGatewayForwarder } from "../src/upstream/registryGateway";
import { resolveMcpMethodForPrime } from "../src/upstream/mcp-session";

const PAYMENT_KEY = "test-payment-context-signing-key-32b!!";
const AUD = "aud";
const SESSION_EXP = Math.floor(Date.now() / 1000) + 3600;

type Hop = {
  method: string;
  httpMethod: string;
  payment: string | null;
  sessionId: string | null;
};

function mockPrimeServer(hops: Hop[]): typeof fetch {
  return (async (_url, init) => {
    const headers = new Headers(init?.headers);
    const httpMethod = (init?.method ?? "GET").toUpperCase();
    const mcpMethod =
      httpMethod === "DELETE" ? "DELETE" : (headers.get("Mcp-Method") ?? "");
    hops.push({
      method: mcpMethod,
      httpMethod,
      payment: headers.get(SIGNED_PAYMENT_HEADER),
      sessionId: headers.get("mcp-session-id"),
    });
    if (httpMethod === "DELETE") {
      return new Response(null, { status: 200 });
    }
    if (mcpMethod === "initialize") {
      return new Response("{}", {
        status: 200,
        headers: {
          "content-type": "application/json",
          "mcp-session-id": "sess-lead",
        },
      });
    }
    if (mcpMethod === "notifications/initialized") {
      return new Response(null, { status: 202 });
    }
    return new Response(
      JSON.stringify({ jsonrpc: "2.0", id: 1, result: { ok: true } }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as typeof fetch;
}

describe("AppSec PR #82 Lead 1 — payment-context jti not reused on prime hops", () => {
  it("handshake hops omit payment; tools/call keeps a single verifiable jti", async () => {
    const hops: Hop[] = [];
    const forwarder = new RegistryGatewayForwarder({
      baseUrl: "http://127.0.0.1:9",
      paymentAud: AUD,
      signingKey: PAYMENT_KEY,
      fetchImpl: mockPrimeServer(hops),
    });

    const res = await forwarder.forward(
      {
        requestId: "r-jti",
        kind: "mcp",
        slug: "btc-insights",
        gatewayPath: "/registry/btc-insights/",
        idpAccessToken: "kc",
        payment: {
          payer: "eip155:84532:0xabc",
          settleRef: "tx:aa",
          sessionExp: SESSION_EXP,
        },
      },
      new Request("https://worker.test/v1/paid/mcp/btc-insights", {
        method: "POST",
        headers: {
          Accept: "application/json",
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "get_network_overview", arguments: {} },
        }),
      }),
    );

    expect(res.status).toBe(200);
    const postHops = hops.filter((h) => h.httpMethod === "POST");
    expect(postHops.map((h) => h.method)).toEqual([
      "initialize",
      "notifications/initialized",
      "tools/call",
    ]);
    expect(postHops[0]?.payment).toBeNull();
    expect(postHops[1]?.payment).toBeNull();
    expect(postHops[2]?.payment).toBeTruthy();

    const guard = createJtiReplayGuard();
    const callPayment = postHops[2]!.payment!;
    const verified = await verifySignedPaymentHeader(
      callPayment,
      PAYMENT_KEY,
      AUD,
      { acceptJti: (jti) => guard.accept(jti) },
    );
    expect(verified).not.toBeNull();
    // Same envelope presented again is rejected (durable jti contract).
    expect(
      await verifySignedPaymentHeader(callPayment, PAYMENT_KEY, AUD, {
        acceptJti: (jti) => guard.accept(jti),
      }),
    ).toBeNull();

    // Pre-fix failure mode: same payment on all three POSTs would fail here.
    for (const hop of postHops.slice(0, 2)) {
      expect(hop.payment).toBeNull();
    }
  });
});

describe("AppSec PR #82 Lead 3 — prime from body.method when header missing", () => {
  it("resolveMcpMethodForPrime reads tools/call from body", async () => {
    const req = new Request("https://worker.test/v1/paid/mcp/btc-insights", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "get_network_overview", arguments: {} },
      }),
    });
    expect(await resolveMcpMethodForPrime(req)).toBe("tools/call");
  });

  it("forwards with priming when Mcp-Method header is absent", async () => {
    const hops: Hop[] = [];
    const forwarder = new RegistryGatewayForwarder({
      baseUrl: "http://127.0.0.1:9",
      paymentAud: AUD,
      signingKey: PAYMENT_KEY,
      fetchImpl: mockPrimeServer(hops),
    });

    const res = await forwarder.forward(
      {
        requestId: "r-body",
        kind: "mcp",
        slug: "btc-insights",
        gatewayPath: "/registry/btc-insights/",
        idpAccessToken: "kc",
        payment: {
          payer: "eip155:84532:0xabc",
          settleRef: "tx:bb",
          sessionExp: SESSION_EXP,
        },
      },
      new Request("https://worker.test/v1/paid/mcp/btc-insights", {
        method: "POST",
        headers: {
          Accept: "application/json",
          "content-type": "application/json",
          // Intentionally no Mcp-Method — Gate 2 / assertMethodHeaderMatch allow.
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "get_network_overview", arguments: {} },
        }),
      }),
    );

    expect(res.status).toBe(200);
    expect(hops.some((h) => h.method === "initialize")).toBe(true);
    expect(
      hops.some((h) => h.httpMethod === "POST" && h.method === "tools/call"),
    ).toBe(true);
    expect(
      hops.find((h) => h.httpMethod === "POST" && h.method === "tools/call")
        ?.sessionId,
    ).toBe("sess-lead");
  });
});

describe("AppSec PR #82 Lead 2 — overall deadline + DELETE teardown", () => {
  it("issues best-effort DELETE after primed tools/call", async () => {
    const hops: Hop[] = [];
    const forwarder = new RegistryGatewayForwarder({
      baseUrl: "http://127.0.0.1:9",
      paymentAud: AUD,
      signingKey: PAYMENT_KEY,
      timeoutMs: 5_000,
      fetchImpl: mockPrimeServer(hops),
    });

    await forwarder.forward(
      {
        requestId: "r-del",
        kind: "mcp",
        slug: "btc-insights",
        gatewayPath: "/registry/btc-insights/",
        idpAccessToken: "kc",
        payment: {
          payer: "eip155:84532:0xabc",
          settleRef: "tx:cc",
          sessionExp: SESSION_EXP,
        },
      },
      new Request("https://worker.test/v1/paid/mcp/btc-insights", {
        method: "POST",
        headers: {
          Accept: "application/json",
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
        }),
      }),
    );

    const del = hops.find((h) => h.httpMethod === "DELETE");
    expect(del).toBeTruthy();
    expect(del?.sessionId).toBe("sess-lead");
    expect(del?.payment).toBeNull();
  });

  it("aborts prime when overall deadline fires during a hop", async () => {
    const forwarder = new RegistryGatewayForwarder({
      baseUrl: "http://127.0.0.1:9",
      paymentAud: AUD,
      signingKey: PAYMENT_KEY,
      timeoutMs: 20,
      fetchImpl: async (_url, init) => {
        const signal = init?.signal;
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => resolve(), 200);
          signal?.addEventListener(
            "abort",
            () => {
              clearTimeout(timer);
              reject(
                new DOMException("The operation was aborted.", "AbortError"),
              );
            },
            { once: true },
          );
          if (signal?.aborted) {
            clearTimeout(timer);
            reject(
              new DOMException("The operation was aborted.", "AbortError"),
            );
          }
        });
        return new Response("{}", {
          status: 200,
          headers: { "mcp-session-id": "late" },
        });
      },
    });

    const res = await forwarder.forward(
      {
        requestId: "r-deadline",
        kind: "mcp",
        slug: "btc-insights",
        gatewayPath: "/registry/btc-insights/",
        idpAccessToken: "kc",
      },
      new Request("https://worker.test/v1/paid/mcp/btc-insights", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
        }),
      }),
    );

    // Prime hop aborted by overall deadline → 502 (not a stacked ~45s wait).
    expect(res.status).toBe(502);
  });
});
