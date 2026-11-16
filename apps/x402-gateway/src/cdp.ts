/**
 * Coinbase CDP Path B — Worker is the resource server; CDP hosts the facilitator.
 *
 * Armed only when X402_SETTLE_MODE=cdp and secrets resolve. Memoizes one
 * initialized resource server per isolate so unpaid challenges return 402
 * without re-hitting CDP /supported on every request.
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

type PaidAppCache = {
  fingerprint: string;
  app: Hono<{ Bindings: Bindings }>;
  ready: Promise<void>;
};

let paidAppCache: PaidAppCache | null = null;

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

function configFingerprint(config: CdpRuntimeConfig): string {
  return [
    config.apiKeyId,
    config.payToAddress,
    config.network,
    config.price,
    config.facilitatorEndpoint,
  ].join("|");
}

function buildPaidApp(config: CdpRuntimeConfig): {
  app: Hono<{ Bindings: Bindings }>;
  resourceServer: x402ResourceServer;
} {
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
  // Initialize once via getOrCreatePaidApp; syncFacilitatorOnStart=false avoids
  // a second /supported round-trip on the memoized instance.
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
  return { app, resourceServer };
}

async function getOrCreatePaidApp(
  config: CdpRuntimeConfig,
): Promise<Hono<{ Bindings: Bindings }>> {
  const fingerprint = configFingerprint(config);
  if (paidAppCache?.fingerprint === fingerprint) {
    await paidAppCache.ready;
    return paidAppCache.app;
  }

  const { app, resourceServer } = buildPaidApp(config);
  const ready = resourceServer.initialize();
  paidAppCache = { fingerprint, app, ready };
  try {
    await ready;
  } catch (error) {
    paidAppCache = null;
    throw error;
  }
  return app;
}

/** Test-only: clear the isolate memo (not used in production paths). */
export function resetPaidAppCacheForTests(): void {
  paidAppCache = null;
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
        error: "service_unavailable",
        message: "Payment path is not available.",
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

  try {
    const app = await getOrCreatePaidApp(resolved.config);
    const upstream = await app.fetch(request, env);
    return withRequestId(upstream, requestId);
  } catch {
    return jsonResponse(
      {
        error: "service_unavailable",
        message: "Payment path is not available.",
      },
      503,
      requestId,
    );
  }
}
