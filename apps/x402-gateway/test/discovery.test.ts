import { describe, expect, it } from "vitest";
import { validateDiscoveryExtension } from "@x402/extensions/bazaar";
import {
  buildPaidPingRouteConfig,
  buildPaidProductRouteConfig,
  PAID_PING_DESCRIPTION,
  PAID_PRODUCT_DESCRIPTION,
  paidPingBazaarExtensions,
  paidProductBazaarExtensions,
} from "../src/discovery";
import { proposedNetworkOverviewContract } from "../src/product";

describe("bazaar discovery metadata", () => {
  it("validates ping and proposed product bazaar extensions", () => {
    const ping = paidPingBazaarExtensions();
    const product = paidProductBazaarExtensions();
    expect(ping.bazaar).toBeTruthy();
    expect(product.bazaar).toBeTruthy();
    expect(validateDiscoveryExtension(ping.bazaar).valid).toBe(true);
    expect(validateDiscoveryExtension(product.bazaar).valid).toBe(true);
  });

  it("keeps route configs consistent with runtime paths and descriptions", () => {
    const accepts = {
      scheme: "exact" as const,
      price: "$0.01",
      network: "eip155:84532" as const,
      payTo: "0x0000000000000000000000000000000000000001" as `0x${string}`,
    };
    const pingRoutes = buildPaidPingRouteConfig(accepts);
    const productRoutes = buildPaidProductRouteConfig(accepts);
    expect(pingRoutes["GET /v1/paid/ping"].description).toBe(
      PAID_PING_DESCRIPTION,
    );
    expect(
      productRoutes["GET /v1/paid/insights/network-overview"].description,
    ).toBe(PAID_PRODUCT_DESCRIPTION);
    expect(pingRoutes["GET /v1/paid/ping"].extensions).toEqual(
      paidPingBazaarExtensions(),
    );
  });

  it("marks the useful product contract as proposed / price unapproved", () => {
    const contract = proposedNetworkOverviewContract();
    expect(contract.status).toBe("proposed");
    expect(contract.priceProposal.approved).toBe(false);
    expect(contract.upstream.capability).toBe("get_network_overview");
    expect(contract.entitlement.cdpAdapter).toBe("proposed");
  });
});
