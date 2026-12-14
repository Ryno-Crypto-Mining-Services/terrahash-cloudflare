import { afterEach, describe, expect, it, vi } from "vitest";
import { validateDiscoveryExtension } from "@x402/extensions/bazaar";
import {
  logBazaarExtension,
  readBazaarExtensionLog,
  sanitizeBazaarReason,
} from "../src/bazaar-extension-log";
import { BTC_INSIGHTS_TOOLS } from "../src/btc-insights-tools";
import {
  buildPaidPingRouteConfig,
  buildPaidProductRouteConfig,
  PAID_MCP_BTC_INSIGHTS_EXAMPLE_TOOL,
  PAID_PING_DESCRIPTION,
  PAID_PRODUCT_DESCRIPTION,
  paidMcpBtcInsightsBazaarExtensions,
  paidMcpToolResourceUrl,
  paidPingBazaarExtensions,
  paidProductBazaarExtensions,
} from "../src/discovery";
import {
  DEFAULT_CDP_FACILITATOR_ENDPOINT,
  isAllowedFacilitatorEndpoint,
} from "../src/env";
import { proposedNetworkOverviewContract } from "../src/product";
import { validateBtcInsightsArguments } from "../src/tool-arguments";

describe("bazaar discovery metadata", () => {
  it("validates ping and proposed product bazaar extensions", () => {
    const ping = paidPingBazaarExtensions();
    const product = paidProductBazaarExtensions();
    expect(ping.bazaar).toBeTruthy();
    expect(product.bazaar).toBeTruthy();
    expect(validateDiscoveryExtension(ping.bazaar).valid).toBe(true);
    expect(validateDiscoveryExtension(product.bazaar).valid).toBe(true);
  });

  it("validates paid MCP btc-insights per-tool bazaar extension", () => {
    const tool = BTC_INSIGHTS_TOOLS.find(
      (entry) => entry.name === PAID_MCP_BTC_INSIGHTS_EXAMPLE_TOOL,
    );
    expect(tool).toBeTruthy();
    const bazaarExt = paidMcpBtcInsightsBazaarExtensions(tool?.name);
    expect(bazaarExt.bazaar).toBeTruthy();
    expect(validateDiscoveryExtension(bazaarExt.bazaar).valid).toBe(true);

    const input = bazaarExt.bazaar.info.input as {
      type?: string;
      toolName?: string;
      transport?: string;
      description?: string;
      inputSchema?: Record<string, unknown>;
      example?: Record<string, unknown>;
    };
    expect(input.type).toBe("mcp");
    expect(input.toolName).toBe(PAID_MCP_BTC_INSIGHTS_EXAMPLE_TOOL);
    expect(input.transport).toBe("streamable-http");
    expect(input.description).toBe(tool?.description);
    expect(input.inputSchema).toEqual(tool?.inputSchema);
    expect(input.example).toEqual(tool?.example);
    expect(validateBtcInsightsArguments(tool!.name, tool!.example)).toBeNull();
    expect(
      paidMcpToolResourceUrl(
        "https://x402.rynocrypto.com/v1/paid/mcp/btc-insights",
        tool!.name,
      ),
    ).toBe(
      "https://x402.rynocrypto.com/v1/paid/mcp/btc-insights#get_network_hashrate",
    );
    expect(
      paidMcpToolResourceUrl(
        "https://worker.test/v1/paid/mcp/btc-insights?tool=other#ignored",
        "get_network_overview",
      ),
    ).toBe("https://worker.test/v1/paid/mcp/btc-insights#get_network_overview");
    expect(bazaarExt.bazaar.schema).toBeTruthy();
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

describe("bazaar extension settle log", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("reads EXTENSION-RESPONSES status and does not log secrets", () => {
    const secret = "eyJhbGciOiJub25lIn0.payload.signaturevalue";
    const fields = readBazaarExtensionLog({
      extensionResponses: {
        bazaar: {
          status: "rejected",
          rejectedReason: `info failed schema validation ${secret}`,
          apiKeySecret: "super-secret-value",
        },
      },
      extensions: {
        bazaar: { info: { input: { type: "mcp" } }, schema: {} },
      },
    });
    expect(fields).toEqual({
      outcome: "rejected",
      status: "rejected",
      source: "extension-responses",
      reason: "info failed schema validation redacted",
    });
    expect(fields.reason).not.toContain(secret);
    expect(fields.reason).not.toContain("payload");
    expect(fields.reason).not.toContain("signaturevalue");
    expect(JSON.stringify(fields)).not.toContain("super-secret-value");
    expect(sanitizeBazaarReason("line\nbreak")).toBe("line_break");
    const jwt =
      "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";
    expect(sanitizeBazaarReason(`schema ${jwt} end`)).toBe(
      "schema redacted end",
    );
    const jwe =
      "eyJhbGciOiJSU0EtT0FFUCIsImVuYyI6IkEyNTZHQ00ifQ.OKOawDo13gRp2ojaHV7LFpZcgV7T6DVZKTy7guT6l.48V1_ALb6US04U3b.5eym8TW_c8SuK0ltJ3rpYIzOeDQz7TALvtu6UG9oMo4vpzs9tX_EFShS8iB7j6jiSdiwkIr3ajwQzaBtQD_A.XFBoMYUZodetZdvTiFvSkQ";
    const jweReason = sanitizeBazaarReason(`schema ${jwe} end`);
    expect(jweReason).toBe("schema redacted end");
    expect(jweReason).not.toContain("5eym8TW");
    expect(jweReason).not.toContain("XFBoMYUZodetZdvTiFvSkQ");
    const directJwe =
      "eyJhbGciOiJkaXIiLCJlbmMiOiJBMjU2R0NNIn0..48V1_ALb6US04U3b.5eym8TW_c8SuK0ltJ3rpYIzOeDQz7TALvtu6UG9oMo4vpzs9tX_EFShS8iB7j6jiSdiwkIr3ajwQzaBtQD_A.XFBoMYUZodetZdvTiFvSkQ";
    expect(sanitizeBazaarReason(`schema ${directJwe} end`)).toBe(
      "schema redacted end",
    );

    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    logBazaarExtension({
      phase: "settle",
      requestId: "req-1\nbad",
      carrier: {
        extensions: { bazaar: { status: "processing" } },
      },
      logWhenAbsent: true,
    });
    expect(info).toHaveBeenCalledTimes(1);
    const line = String(info.mock.calls[0]?.[0]);
    expect(line).toContain("event=bazaar_extension");
    expect(line).toContain("phase=settle");
    expect(line).toContain("outcome=accepted");
    expect(line).toContain("status=processing");
    expect(line).toContain("source=extensions");
    expect(line).toContain("request_id=req-1_bad");
    expect(line).not.toContain("\n");

    info.mockClear();
    logBazaarExtension({
      phase: "verify",
      requestId: "req-2",
      carrier: {},
      logWhenAbsent: false,
    });
    expect(info).not.toHaveBeenCalled();
  });

  it("treats a discovery declaration without status as absent", () => {
    expect(
      readBazaarExtensionLog({
        extensions: {
          bazaar: {
            info: { input: { type: "mcp", toolName: "get_network_overview" } },
            schema: { type: "object" },
          },
        },
      }),
    ).toEqual({
      outcome: "absent",
      status: "absent",
      source: "none",
      reason: "-",
    });
  });
});
