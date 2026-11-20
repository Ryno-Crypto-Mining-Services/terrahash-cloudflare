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

  it("marks founder-approved $0.01 product price on Option B public-chain slice", () => {
    const contract = proposedNetworkOverviewContract();
    expect(contract.status).toBe("proposed");
    expect(contract.priceProposal.approved).toBe(true);
    expect(contract.priceProposal.amount).toBe("$0.01");
    expect(contract.priceProposal.network).toBe("eip155:84532");
    expect(contract.upstream.capability).toBe("get_network_overview");
    expect(contract.upstream.provider).toBe("public-chain");
    expect(contract.upstream.licenseCommercialRedistribution).toBe(
      "option-b-public-chain-slice",
    );
    expect(contract.entitlement.cdpAdapter).toBe(
      "worker-evidence-mapper-ready",
    );
    expect(contract.outputExample.data).not.toHaveProperty("hashrate_eh_s");
    expect(contract.outputExample.provenance.source).toBe("public-chain");
    expect(contract.outputExample.provenance).toHaveProperty(
      "freshness_limit_seconds",
    );
    expect(contract.outputExample.provenance).toHaveProperty(
      "source_timestamp",
    );
    expect(contract.outputExample.data.block_height.unit).toBe("blocks");
    expect(contract.outputExample.data.difficulty.unit).toBe("dimensionless");
  });
});
