/**
 * Test-only D2 harness: mount product behind paymentMiddleware with a mocked
 * facilitator. Not imported by the live Worker entrypoint.
 */

import { Hono } from "hono";
import { createFacilitatorConfig } from "@coinbase/x402";
import { HTTPFacilitatorClient, x402ResourceServer } from "@x402/core/server";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { paymentMiddleware } from "@x402/hono";
import { buildPaidProductRouteConfig } from "../src/discovery";
import type { CdpRuntimeConfig } from "../src/env";
import { PAID_PRODUCT_PATH } from "../src/env";
import { productDeliveryHttpBody } from "../src/cdp";
import {
  resolveProductDelivery,
  type OverviewDeliveryStub,
} from "../src/product-delivery";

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
  // Same dual-@x402/core bridge as src/cdp.ts (core/hono 2.32 vs evm peer 2.31).
  app.use(
    PAID_PRODUCT_PATH,
    paymentMiddleware(
      routes,
      resourceServer as unknown as Parameters<typeof paymentMiddleware>[1],
      undefined,
      undefined,
      false,
    ),
  );
  app.get(PAID_PRODUCT_PATH, (c) => {
    const result = resolveProductDelivery(deliveryStub);
    return c.json(productDeliveryHttpBody(result), result.status);
  });
  return { app, resourceServer };
}
