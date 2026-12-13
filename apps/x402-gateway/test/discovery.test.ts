import { describe, expect, it } from "vitest";
import { validateDiscoveryExtension } from "@x402/extensions/bazaar";
import {
  buildPaidPingRouteConfig,
  buildPaidProductRouteConfig,
  PAID_MCP_BTC_INSIGHTS_EXAMPLE_TOOL,
  PAID_MCP_BTC_INSIGHTS_OUTPUT_EXAMPLE,
  PAID_MCP_BTC_INSIGHTS_REQUEST_BODY_EXAMPLE,
  PAID_PING_DESCRIPTION,
  PAID_PRODUCT_DESCRIPTION,
  paidMcpBtcInsightsBazaarExtensions,
  paidPingBazaarExtensions,
  paidProductBazaarExtensions,
} from "../src/discovery";
import {
  DEFAULT_CDP_FACILITATOR_ENDPOINT,
  isAllowedFacilitatorEndpoint,
} from "../src/env";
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

  it("validates paid MCP btc-insights HTTP POST bazaar extension shape", () => {
    const bazaarExt = paidMcpBtcInsightsBazaarExtensions();
    expect(bazaarExt.bazaar).toBeTruthy();
    expect(validateDiscoveryExtension(bazaarExt.bazaar).valid).toBe(true);

    const input = bazaarExt.bazaar.info.input as {
      type?: string;
      method?: string;
      bodyType?: string;
      body?: Record<string, unknown>;
    };
    expect(input.type).toBe("http");
    expect(input.method).toBe("POST");
    expect(input.bodyType).toBe("json");
    expect(input.body).toEqual(PAID_MCP_BTC_INSIGHTS_REQUEST_BODY_EXAMPLE);
    expect((input.body?.params as { name?: string } | undefined)?.name).toBe(
      PAID_MCP_BTC_INSIGHTS_EXAMPLE_TOOL,
    );

    expect(bazaarExt.bazaar.info.output?.type).toBe("json");
    expect(bazaarExt.bazaar.info.output?.example).toEqual(
      PAID_MCP_BTC_INSIGHTS_OUTPUT_EXAMPLE,
    );
    expect(bazaarExt.bazaar.schema).toBeTruthy();
    const outputExampleSchema = (
      bazaarExt.bazaar.schema as {
        properties?: {
          output?: { properties?: { example?: unknown } };
        };
      }
    ).properties?.output?.properties?.example;
    expect(outputExampleSchema).toBeTruthy();
  });

  it("keeps CDP facilitator client base (not x402.org, not /facilitator suffix)", () => {
    expect(DEFAULT_CDP_FACILITATOR_ENDPOINT).toBe(
      "https://api.cdp.coinbase.com/platform/v2/x402",
    );
    expect(isAllowedFacilitatorEndpoint(DEFAULT_CDP_FACILITATOR_ENDPOINT)).toBe(
      true,
    );
    expect(isAllowedFacilitatorEndpoint("https://x402.org/facilitator")).toBe(
      false,
    );
    // Wizard Express scaffold often appends /facilitator; Worker JWT paths
    // bind to .../x402/verify|settle|supported — reject the suffix.
    expect(
      isAllowedFacilitatorEndpoint(
        "https://api.cdp.coinbase.com/platform/v2/x402/facilitator",
      ),
    ).toBe(false);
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
