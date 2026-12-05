/**
 * Allowlisted mcp-gateway-registry upstream client.
 *
 * Host comes only from REGISTRY_GATEWAY_BASE_URL (binding). Caller-supplied
 * hosts/redirects are rejected. Uses injected fetchImpl so CI
 * forbid-outbound-fetch can keep scanning top-level sources without banning
 * this controlled module (same pattern as public-chain.ts).
 */

import {
  REQUEST_ID_HEADER,
  SIGNED_PAYMENT_HEADER,
  applyRegistryUpstreamAccept,
  buildSignedPaymentHeader,
  stripCallerIdentityHeaders,
} from "./headers";
import {
  mcpSessionPrimeFailureResponse,
  primeRegistryMcpSession,
  resolveMcpMethodForPrime,
  shouldPrimeMcpSession,
  teardownRegistryMcpSession,
} from "./mcp-session";
import {
  markPaidHopDispatched,
  type UpstreamForwardContext,
  type UpstreamForwarder,
} from "./types";

export type RegistryGatewayConfig = {
  /** Absolute https base URL (or http loopback for tests). */
  baseUrl: string;
  /** Audience claim for signed payment header. */
  paymentAud: string;
  /**
   * HMAC key binding (X402_PAYMENT_CONTEXT_SIGNING_KEY). Required whenever a
   * paid forward attaches payment context — arming refuses empty values.
   */
  signingKey: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** Dedicated MCP DELETE deadline (Lead 3). Default 2s. */
  teardownTimeoutMs?: number;
  /**
   * Schedule background work (Cloudflare `ctx.waitUntil`). When set, MCP
   * session DELETE runs after the paid response returns. When omitted, DELETE
   * is awaited inline (unit tests that do not inject a scheduler).
   */
  scheduleBackground?: (work: Promise<unknown>) => void;
};

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_TEARDOWN_TIMEOUT_MS = 2_000;

export function isAllowedRegistryBaseUrl(baseUrl: string): boolean {
  try {
    const url = new URL(baseUrl);
    if (url.username || url.password) {
      return false;
    }
    if (url.search !== "" || url.hash !== "") {
      return false;
    }
    if (url.protocol === "https:") {
      return url.port === "" || url.port === "443";
    }
    // Loopback http for local/mocked tests only.
    if (url.protocol === "http:") {
      const host = url.hostname.toLowerCase();
      return (
        host === "127.0.0.1" ||
        host === "localhost" ||
        host === "::1" ||
        host.endsWith(".localhost")
      );
    }
    return false;
  } catch {
    return false;
  }
}

function joinGatewayUrl(baseUrl: string, gatewayPath: string): URL {
  const base = new URL(baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`);
  const path = gatewayPath.startsWith("/") ? gatewayPath.slice(1) : gatewayPath;
  return new URL(path, base);
}

export class RegistryGatewayForwarder implements UpstreamForwarder {
  private readonly config: Required<
    Pick<
      RegistryGatewayConfig,
      | "baseUrl"
      | "paymentAud"
      | "signingKey"
      | "timeoutMs"
      | "teardownTimeoutMs"
    >
  > &
    Pick<RegistryGatewayConfig, "fetchImpl" | "scheduleBackground">;

  constructor(config: RegistryGatewayConfig) {
    if (!isAllowedRegistryBaseUrl(config.baseUrl)) {
      throw new Error("REGISTRY_GATEWAY_BASE_URL is not allowlisted");
    }
    if (!config.signingKey || config.signingKey.length === 0) {
      throw new Error("X402_PAYMENT_CONTEXT_SIGNING_KEY is required");
    }
    this.config = {
      baseUrl: config.baseUrl.replace(/\/$/, ""),
      paymentAud: config.paymentAud,
      signingKey: config.signingKey,
      fetchImpl: config.fetchImpl,
      timeoutMs: config.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      teardownTimeoutMs:
        config.teardownTimeoutMs ?? DEFAULT_TEARDOWN_TIMEOUT_MS,
      scheduleBackground: config.scheduleBackground,
    };
  }

  /** Prefer waitUntil when wired; otherwise await so harnesses observe DELETE. */
  private async runTeardown(work: Promise<unknown>): Promise<void> {
    const schedule = this.config.scheduleBackground;
    if (schedule) {
      try {
        schedule(work);
      } catch {
        // Lead 5: waitUntil must not fail the paid response after work landed.
        void work;
      }
      return;
    }
    await work;
  }

  private teardownSignal(): AbortSignal {
    // Lead 3: DELETE must not share the exhausted overall deadline.
    return AbortSignal.timeout(this.config.teardownTimeoutMs);
  }

  async forward(
    ctx: UpstreamForwardContext,
    request: Request,
  ): Promise<Response> {
    const target = joinGatewayUrl(this.config.baseUrl, ctx.gatewayPath);
    // Defend against open redirects: final hostname must match configured base.
    const baseHost = new URL(this.config.baseUrl).hostname.toLowerCase();
    if (target.hostname.toLowerCase() !== baseHost) {
      return new Response("Bad Gateway", { status: 502 });
    }

    const headers = stripCallerIdentityHeaders(request.headers);
    applyRegistryUpstreamAccept(headers);
    headers.set("Authorization", `Bearer ${ctx.idpAccessToken}`);
    headers.set(REQUEST_ID_HEADER, ctx.requestId);
    headers.delete("host");

    if (ctx.payment) {
      const signed = await buildSignedPaymentHeader({
        slug: ctx.slug,
        payer: ctx.payment.payer,
        settleRef: ctx.payment.settleRef,
        sessionExp: ctx.payment.sessionExp,
        aud: this.config.paymentAud,
        signingKey: this.config.signingKey,
      });
      headers.set(SIGNED_PAYMENT_HEADER, signed);
    }

    const fetchImpl = this.config.fetchImpl ?? fetch;
    // One overall deadline for prime + tools/call (not stacked per-hop 15s).
    const overallSignal = AbortSignal.timeout(this.config.timeoutMs);
    const mcpMethod = await resolveMcpMethodForPrime(request);
    if (mcpMethod && !request.headers.get("Mcp-Method")?.trim()) {
      headers.set("Mcp-Method", mcpMethod);
    }

    let primedSessionId: string | undefined;
    let primedProtocolVersion: string | undefined;
    if (shouldPrimeMcpSession(ctx.kind, mcpMethod)) {
      const primed = await primeRegistryMcpSession({
        fetchImpl,
        targetUrl: target.toString(),
        baseHeaders: headers,
        requestId: ctx.requestId,
        signal: overallSignal,
        teardownTimeoutMs: this.config.teardownTimeoutMs,
        scheduleBackground: this.config.scheduleBackground,
      });
      if (!primed.ok) {
        return mcpSessionPrimeFailureResponse(primed, ctx.requestId);
      }
      primedSessionId = primed.sessionId;
      primedProtocolVersion = primed.protocolVersion;
      headers.set("mcp-session-id", primed.sessionId);
      headers.set("MCP-Protocol-Version", primed.protocolVersion);
      // tools/call body may differ from the original Content-Length.
      headers.delete("content-length");
      headers.delete("transfer-encoding");
      headers.delete("content-encoding");
    }

    const init: RequestInit = {
      method: request.method,
      headers,
      redirect: "manual",
      signal: overallSignal,
    };
    if (request.method !== "GET" && request.method !== "HEAD") {
      init.body = request.body;
      // @ts-expect-error duplex required for streaming body in some runtimes
      init.duplex = "half";
    }

    // Lead 2 / N1: mark dispatched only after fetchImpl is successfully
    // invoked. If the overall deadline was already aborted (prime burned the
    // budget) or fetchImpl throws before returning a promise, do not charge.
    // Once the hop promise exists, keep the unit on later rejection (timeout
    // mid-flight, connection reset after send, etc.).
    let paidHopDispatched = false;
    let upstream: Response;
    try {
      if (overallSignal.aborted) {
        throw new DOMException("The operation was aborted.", "AbortError");
      }
      const pending = fetchImpl(target.toString(), init);
      paidHopDispatched = true;
      upstream = await pending;
    } catch {
      if (primedSessionId) {
        await this.runTeardown(
          teardownRegistryMcpSession({
            fetchImpl,
            targetUrl: target.toString(),
            baseHeaders: headers,
            sessionId: primedSessionId,
            signal: this.teardownSignal(),
            protocolVersion: primedProtocolVersion,
          }),
        );
      }
      const unavailable = new Response(
        JSON.stringify({
          error: "upstream_unavailable",
          message: "Registry gateway request failed.",
        }),
        {
          status: 502,
          headers: {
            "content-type": "application/json",
            [REQUEST_ID_HEADER]: ctx.requestId,
          },
        },
      );
      return paidHopDispatched
        ? markPaidHopDispatched(unavailable)
        : unavailable;
    }

    if (primedSessionId) {
      // Lead C: when scheduleBackground (waitUntil) is set, return paid
      // response without waiting on DELETE. Lead 3: dedicated teardown signal.
      await this.runTeardown(
        teardownRegistryMcpSession({
          fetchImpl,
          targetUrl: target.toString(),
          baseHeaders: headers,
          sessionId: primedSessionId,
          signal: this.teardownSignal(),
          protocolVersion: primedProtocolVersion,
        }),
      );
    }

    return markPaidHopDispatched(upstream);
  }
}
