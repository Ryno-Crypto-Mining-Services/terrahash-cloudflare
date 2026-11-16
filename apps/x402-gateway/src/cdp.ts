/**
 * Coinbase CDP Path B — Worker is the resource server; CDP hosts the facilitator.
 *
 * Armed only when X402_SETTLE_MODE=cdp and secrets resolve. No origin proxy,
 * no CORS, no homemade settle.
 */

import { Hono } from "hono";
import { createFacilitatorConfig } from "@coinbase/x402";
import { HTTPFacilitatorClient, x402ResourceServer } from "@x402/core/server";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { paymentMiddleware } from "@x402/hono";
import type { CdpRuntimeConfig, WorkerEnv } from "./env";
import { PAID_PING_PATH, PAID_PING_ROUTE, resolveCdpConfig } from "./env";
import { jsonResponse, withRequestId } from "./response";

type Bindings = WorkerEnv;

export function buildPaidRoutes(config: CdpRuntimeConfig) {
  return {
    [PAID_PING_ROUTE]: {
      accepts: {
        scheme: "exact" as const,
        price: config.price,
        network: config.network,
        payTo: config.payToAddress,
      },
      description: "Autopilot x402 Path B paid ping (USDC on Base via CDP)",
      mimeType: "application/json",
    },
  };
}

function buildPaidApp(config: CdpRuntimeConfig): Hono<{ Bindings: Bindings }> {
  const facilitatorConfig = createFacilitatorConfig(
    config.apiKeyId,
    config.apiKeySecret,
  );
  const facilitatorClient = new HTTPFacilitatorClient({
    url: config.facilitatorEndpoint,
    createAuthHeaders: facilitatorConfig.createAuthHeaders,
  });
  const resourceServer = new x402ResourceServer(facilitatorClient).register(
    config.network,
    new ExactEvmScheme(),
  );

  const routes = buildPaidRoutes(config);

  const app = new Hono<{ Bindings: Bindings }>();
  app.use(
    PAID_PING_PATH,
    paymentMiddleware(routes, resourceServer, undefined, undefined, false),
  );
  app.get(PAID_PING_PATH, (c) =>
    c.json({
      status: "ok",
      service: "x402-gateway",
      path: PAID_PING_PATH,
      settle: "cdp",
      note: "Payment verified and settled via Coinbase CDP facilitator",
    }),
  );
  return app;
}

/**
 * Handle Path B traffic when settle mode is cdp.
 * Returns null when this module should not handle the request.
 */
export async function handleCdpRequest(
  request: Request,
  env: WorkerEnv,
  requestId: string,
): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.pathname !== PAID_PING_PATH) {
    return null;
  }

  const resolved = resolveCdpConfig(env);
  if (!resolved.ok) {
    return jsonResponse(
      {
        error: "cdp_not_configured",
        message:
          "Path B settle mode is cdp but Worker secrets are incomplete. Elvis must set CDP_API_KEY, CDP_API_SECRET, PAY_TO_ADDRESS (and optional CDP_FACILITATOR_ENDPOINT).",
        detail: resolved.reason,
      },
      503,
      requestId,
    );
  }

  if (request.method !== "GET") {
    return jsonResponse({ error: "method_not_allowed" }, 405, requestId, {
      Allow: "GET",
    });
  }

  const app = buildPaidApp(resolved.config);
  const upstream = await app.fetch(request, env);
  return withRequestId(upstream, requestId);
}
