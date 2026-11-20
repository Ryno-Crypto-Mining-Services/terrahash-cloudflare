/**
 * Coinbase CDP Path B — Worker is the resource server; CDP hosts the facilitator.
 *
 * Armed only when X402_SETTLE_MODE=cdp and secrets resolve. Memoizes one
 * initialized resource server per isolate so unpaid challenges return 402
 * without re-hitting CDP /supported on every request.
 *
 * Settlement timing (pinned @x402/hono): verify → handler → settle on success.
 * Handler status >= 400 cancels settlement (no charge). Product delivery that
 * is not ready therefore must not register a settleable route.
 */

import { Hono } from "hono";
import { createFacilitatorConfig } from "@coinbase/x402";
import { HTTPFacilitatorClient, x402ResourceServer } from "@x402/core/server";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { paymentMiddleware } from "@x402/hono";
import {
  buildPaidPingRouteConfig,
  buildPaidProductRouteConfig,
  PAID_PING_OUTPUT_EXAMPLE,
  PAID_PRODUCT_DESCRIPTION,
} from "./discovery";
import type { CdpRuntimeConfig, WorkerEnv } from "./env";
import {
  PAID_PING_PATH,
  PAID_PRODUCT_PATH,
  PAID_PRODUCT_ROUTE,
  resolveCdpConfig,
} from "./env";
import {
  cancelsSettlement,
  resolveProductDelivery,
  type OverviewDeliveryStub,
  type ProductDeliveryResult,
} from "./product-delivery";
import { jsonResponse, withRequestId } from "./response";

type Bindings = WorkerEnv;

type PaidAppCache = {
  fingerprint: string;
  app: Hono<{ Bindings: Bindings }>;
  ready: Promise<void>;
};

let paidAppCache: PaidAppCache | null = null;

/**
 * Settle-registered routes for the live Worker. Product path is intentionally
 * omitted — TA-214 keeps `GET /v1/paid/insights/network-overview` fail-closed
 * without settle registration until D1–D7 + TA-221.
 */
export function buildPaidRoutes(config: CdpRuntimeConfig) {
  const routes = buildPaidPingRouteConfig({
    scheme: "exact",
    price: config.price,
    network: config.network,
    payTo: config.payToAddress,
  });
  if (PAID_PRODUCT_ROUTE in routes) {
    throw new Error(
      "Product route must not be settle-registered on the live Worker",
    );
  }
  return routes;
}

/** JSON body for product handler responses (live fail-closed + D2 harness). */
export function productDeliveryHttpBody(
  result: ProductDeliveryResult,
): Record<string, unknown> {
  if (result.ok) {
    return { ...result.body };
  }
  return {
    error: result.error,
    message: result.message,
    resource: result.resource,
    description: PAID_PRODUCT_DESCRIPTION,
  };
}

function configFingerprint(config: CdpRuntimeConfig): string {
  return [
    config.apiKeyId,
    config.payToAddress,
    config.network,
    config.price,
    config.productPrice,
    config.facilitatorEndpoint,
    config.productEnabled ? "product:on" : "product:off",
    config.productDeliveryReady ? "delivery:ready" : "delivery:blocked",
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
      ...PAID_PING_OUTPUT_EXAMPLE,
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
 * Live product path response: Option B stub defaults to unavailable (≥400)
 * and is never settle-registered. Same delivery evaluator as the D2 harness.
 */
export function productFailClosedResponse(
  requestId: string,
  stub?: OverviewDeliveryStub,
): Response {
  const result = resolveProductDelivery(stub);
  if (!cancelsSettlement(result) && result.ok) {
    // Live Worker must not serve a successful paid body while settle is off.
    return jsonResponse(
      {
        error: "upstream_unavailable",
        message:
          "Paid product path is not settle-registered; delivery withheld.",
        resource: "btc.network_overview",
        description: PAID_PRODUCT_DESCRIPTION,
      },
      503,
      requestId,
    );
  }
  return jsonResponse(
    productDeliveryHttpBody(result),
    result.status,
    requestId,
  );
}

/**
 * Test / D2 harness only: mount product behind paymentMiddleware so a mocked
 * facilitator can prove verify → handler ≥400 → settle cancelled.
 * Not used by the live Worker fetch path (product stays unregistered).
 */
export function buildProductCancelSettleHarness(options: {
  config: CdpRuntimeConfig;
  deliveryStub: OverviewDeliveryStub;
}): {
  app: Hono;
  resourceServer: x402ResourceServer;
} {
  const { config, deliveryStub } = options;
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

  const routes = buildPaidProductRouteConfig({
    scheme: "exact",
    price: config.productPrice,
    network: config.network,
    payTo: config.payToAddress,
  });

  const app = new Hono();
  app.use(
    PAID_PRODUCT_PATH,
    paymentMiddleware(routes, resourceServer, undefined, undefined, false),
  );
  app.get(PAID_PRODUCT_PATH, (c) => {
    const result = resolveProductDelivery(deliveryStub);
    return c.json(productDeliveryHttpBody(result), result.status);
  });
  return { app, resourceServer };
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

  if (url.pathname === PAID_PRODUCT_PATH) {
    // Fail closed: no settleable product registration (TA-214 / Decision 2).
    // Stale/unavailable stub returns ≥400 before any settle could run.
    return productFailClosedResponse(requestId);
  }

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
