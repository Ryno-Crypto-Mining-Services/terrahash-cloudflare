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
 *
 * TA-221: product settle registration opens only when both
 * `X402_PRODUCT_ENABLED` and `X402_PRODUCT_DELIVERY_READY` are truthy.
 * TA-223: Base mainnet (`eip155:8453`) stays fail-closed for product settle
 * until a separate founder arm — dual flags alone must not open mainnet.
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
import type { EntitlementClient } from "./entitlement-client";
import {
  entitlementIntakeUrl,
  entitlementReportEnabled,
  NETWORK_BASE_MAINNET,
  PAID_PING_PATH,
  PAID_PRODUCT_PATH,
  PAID_PRODUCT_ROUTE,
  productDeliveryReady,
  productEnabled,
  resolveCdpConfig,
  resolveConfiguredNetwork,
} from "./env";
import {
  attachProductEntitlementReporter,
  createEntitlementClientFromEnv,
  type EntitlementFetchImpl,
} from "./entitlement-report";
import {
  cancelsSettlement,
  resolveProductDelivery,
  type OverviewDeliveryStub,
  type ProductDeliveryResult,
} from "./product-delivery";
import { fetchPublicChainObservation } from "./public-chain";
import { jsonResponse, withRequestId } from "./response";

type Bindings = WorkerEnv;

type PaidAppCache = {
  fingerprint: string;
  app: Hono<{ Bindings: Bindings }>;
  ready: Promise<void>;
};

let paidAppCache: PaidAppCache | null = null;

/**
 * Both flags required before the product route may settle-register.
 * Mainnet product settle remains closed until TA-223 (fail closed).
 */
export function productSettleRegistrationOpen(
  config: CdpRuntimeConfig,
): boolean {
  if (!config.productEnabled || !config.productDeliveryReady) {
    return false;
  }
  // Dual product flags must never open settle registration on Base mainnet.
  if (config.network === NETWORK_BASE_MAINNET) {
    return false;
  }
  return true;
}

type PaidRouteConfig = ReturnType<typeof buildPaidPingRouteConfig> &
  Partial<ReturnType<typeof buildPaidProductRouteConfig>>;

/**
 * Settle-registered routes for the live Worker. Product path is included only
 * when TA-221 dual flags are on (Option B network-overview only).
 */
export function buildPaidRoutes(config: CdpRuntimeConfig): PaidRouteConfig {
  const routes: PaidRouteConfig = {
    ...buildPaidPingRouteConfig({
      scheme: "exact",
      price: config.price,
      network: config.network,
      payTo: config.payToAddress,
    }),
  };

  if (productSettleRegistrationOpen(config)) {
    return {
      ...routes,
      ...buildPaidProductRouteConfig({
        scheme: "exact",
        price: config.productPrice,
        network: config.network,
        payTo: config.payToAddress,
      }),
    };
  }

  if (PAID_PRODUCT_ROUTE in routes) {
    throw new Error(
      "Product route must not be settle-registered without delivery-ready flags",
    );
  }
  return routes;
}

/**
 * JSON body for product handler responses (live fail-closed + D2 harness).
 * Omits `detail` so internal upstream reasons never reach clients (TA-225).
 */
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

function configFingerprint(
  config: CdpRuntimeConfig,
  entitlement?: { reportEnabled: boolean; intakeUrl: string },
): string {
  return [
    config.apiKeyId,
    config.payToAddress,
    config.network,
    config.price,
    config.productPrice,
    config.facilitatorEndpoint,
    config.productEnabled ? "product:on" : "product:off",
    config.productDeliveryReady ? "delivery:ready" : "delivery:blocked",
    entitlement?.reportEnabled ? "entitlement:on" : "entitlement:off",
    entitlement?.intakeUrl || "intake:none",
  ].join("|");
}

async function resolveLiveProductDelivery(): Promise<ProductDeliveryResult> {
  const fetched = await fetchPublicChainObservation();
  if (!fetched.ok) {
    return resolveProductDelivery({
      mode: "unavailable",
      reason: fetched.reason,
    });
  }
  return resolveProductDelivery({
    mode: "observation",
    observation: fetched.observation,
  });
}

/**
 * Bridge gateway `@x402/core` (2.32) into `@x402/hono` 2.31 middleware types.
 * Dependabot #67 leaves dual core (app-local 2.32 vs root 2.31 for hono/evm);
 * dual install is intentional until the grouped `@x402/*` bump (#69).
 * Runtime settle-order is unchanged.
 */
function resourceServerForHonoMiddleware(
  resourceServer: x402ResourceServer,
): Parameters<typeof paymentMiddleware>[1] {
  return resourceServer as unknown as Parameters<typeof paymentMiddleware>[1];
}

function buildPaidApp(
  config: CdpRuntimeConfig,
  entitlementClient?: EntitlementClient,
): {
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

  // Gate 2: after product settle → Autopilot entitlement (client may be disabled).
  if (entitlementClient) {
    attachProductEntitlementReporter(resourceServer, {
      client: entitlementClient,
      network: config.network,
      productPrice: config.productPrice,
      payTo: config.payToAddress,
    });
  }

  const routes = buildPaidRoutes(config);
  const productOpen = productSettleRegistrationOpen(config);
  const honoResourceServer = resourceServerForHonoMiddleware(resourceServer);

  const app = new Hono<{ Bindings: Bindings }>();
  // Initialize once via getOrCreatePaidApp; syncFacilitatorOnStart=false avoids
  // a second /supported round-trip on the memoized instance.
  app.use(
    PAID_PING_PATH,
    paymentMiddleware(routes, honoResourceServer, undefined, undefined, false),
  );
  app.get(PAID_PING_PATH, (c) =>
    c.json({
      ...PAID_PING_OUTPUT_EXAMPLE,
    }),
  );

  if (productOpen) {
    app.use(
      PAID_PRODUCT_PATH,
      paymentMiddleware(
        routes,
        honoResourceServer,
        undefined,
        undefined,
        false,
      ),
    );
    app.get(PAID_PRODUCT_PATH, async (c) => {
      const result = await resolveLiveProductDelivery();
      return c.json(productDeliveryHttpBody(result), result.status);
    });
  }

  return { app, resourceServer };
}

async function getOrCreatePaidApp(
  config: CdpRuntimeConfig,
  options?: {
    entitlementClient?: EntitlementClient;
    entitlementFingerprint?: { reportEnabled: boolean; intakeUrl: string };
  },
): Promise<Hono<{ Bindings: Bindings }>> {
  const fingerprint = configFingerprint(
    config,
    options?.entitlementFingerprint,
  );
  if (paidAppCache?.fingerprint === fingerprint) {
    await paidAppCache.ready;
    return paidAppCache.app;
  }

  const { app, resourceServer } = buildPaidApp(
    config,
    options?.entitlementClient,
  );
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
 * Live product path when settle registration is off: defaults to unavailable
 * (≥400) and is never settle-registered. Static Option B fixture stamps stay
 * as authored and are never relabeled fresh in production (TA-235).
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

async function handlePaidPath(
  request: Request,
  env: WorkerEnv,
  requestId: string,
  fetchImpl?: EntitlementFetchImpl,
): Promise<Response> {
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
    // Injected fetchImpl for entitlement HTTP transport (forbid-outbound-fetch).
    // Default to the Workers runtime binding via alias (call through the alias only).
    const entitlementFetch: EntitlementFetchImpl = fetchImpl ?? fetch;
    const entitlementClient = createEntitlementClientFromEnv(
      env,
      entitlementFetch,
    );
    const app = await getOrCreatePaidApp(resolved.config, {
      entitlementClient,
      entitlementFingerprint: {
        reportEnabled: entitlementReportEnabled(env),
        intakeUrl: entitlementIntakeUrl(env),
      },
    });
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
    // Dual flags gate settle registration even before CDP config resolves.
    if (!productEnabled(env) || !productDeliveryReady(env)) {
      return productFailClosedResponse(requestId);
    }
    // TA-223: product settle stays off on Base mainnet until founder arm.
    if (resolveConfiguredNetwork(env) === NETWORK_BASE_MAINNET) {
      return productFailClosedResponse(requestId);
    }
    return handlePaidPath(request, env, requestId);
  }

  if (url.pathname !== PAID_PING_PATH) {
    return null;
  }

  return handlePaidPath(request, env, requestId);
}
