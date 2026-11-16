/**
 * TerraHash x402 gateway Worker — MG Path A health stub.
 *
 * Monetization Gateway (zone Dashboard/API) owns 402 challenge/settle and
 * mints PAYMENT-CONTEXT. This Worker is not a facilitator, not Path B
 * x402-proxy, and never proxies unpaid traffic to a paid origin.
 *
 * Billable settlement remains founder-gated: MONETIZATION_GATEWAY_MODE stays
 * stub until MG beta + wallet + allowlisted rule are explicitly enabled.
 */

const requestIdHeader = "X-Request-ID";

type WorkerEnv = {
  MONETIZATION_GATEWAY_MODE?: string;
  SERVICE_NAME?: string;
};

function response(
  body: BodyInit | null,
  status: number,
  requestId: string,
  headers: HeadersInit = {},
): Response {
  const responseHeaders = new Headers(headers);
  responseHeaders.set(requestIdHeader, requestId);
  responseHeaders.set("X-Content-Type-Options", "nosniff");
  return new Response(body, { status, headers: responseHeaders });
}

function serviceName(env: WorkerEnv): string {
  const name = env.SERVICE_NAME?.trim();
  return name && name.length > 0 ? name : "x402-gateway";
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const requestId = crypto.randomUUID();
    const url = new URL(request.url);

    if (url.pathname === "/healthz") {
      if (request.method !== "GET") {
        return response(null, 405, requestId, { Allow: "GET" });
      }
      return response(
        JSON.stringify({
          status: "ok",
          service: serviceName(env),
          monetization_gateway_mode:
            env.MONETIZATION_GATEWAY_MODE?.trim().toLowerCase() || "stub",
        }),
        200,
        requestId,
        {
          "Cache-Control": "no-store",
          "Content-Type": "application/json; charset=utf-8",
        },
      );
    }

    // Payment and invoke paths stay closed. MG Path A prices resources at the
    // zone edge later; this stub must not accept settle or forward unpaid
    // traffic. Autopilot edge-gateway owns /v1/invocations.
    return response("Not Found", 404, requestId, {
      "Content-Type": "text/plain; charset=utf-8",
    });
  },
};
