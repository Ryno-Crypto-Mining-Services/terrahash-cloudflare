import { afterEach, describe, expect, it, vi } from "vitest";
import {
  decodePaymentRequiredHeader,
  encodePaymentRequiredHeader,
} from "@x402/core/http";
import { x402ResourceServer } from "@x402/core/server";
import type { PaymentPayload } from "@x402/core/types";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import {
  bazaarResourceServerExtension,
  declareDiscoveryExtension,
  validateDiscoveryExtension,
} from "@x402/extensions/bazaar";
import {
  PAID_MCP_PAYMENT_REQUIRED_ERROR,
  createCdpSessionPaymentGate,
  resetSessionCdpServerCacheForTests,
} from "../src/cdp-session-gate";
import { NETWORK_BASE_SEPOLIA, type CdpRuntimeConfig } from "../src/env";
import type { PaidRouteRow } from "../src/paid-routes";
import {
  logBazaarExtension,
  readBazaarExtensionLog,
  sanitizeBazaarReason,
} from "../src/bazaar-extension-log";
import paidRoutesJson from "../config/paid-routes.json";
import { BTC_INSIGHTS_TOOLS } from "../src/btc-insights-tools";
import {
  decision6PaidAllowlistError,
  descriptionMentionsHiTool,
} from "../src/decision6-paid-tools";
import {
  buildPaidPingRouteConfig,
  buildPaidProductRouteConfig,
  PAID_MCP_BARE_HTTP_ARGUMENTS_DESCRIPTION,
  PAID_MCP_BARE_HTTP_OUTPUT_EXAMPLE,
  PAID_MCP_BAZAAR_CATALOG_DESCRIPTIONS,
  PAID_MCP_BTC_INSIGHTS_EXAMPLE_TOOL,
  PAID_MCP_PER_CALL_PRICE_SENTENCE,
  PAID_PING_DESCRIPTION,
  paidMcpBareHttpServerDescription,
  paidMcpBazaarCatalogDescription,
  paidMcpBtcInsightsBareHttpBazaarExtensions,
  paidMcpBtcInsightsDescription,
  paidMcpChallengeResourceDescription,
  PAID_PRODUCT_DESCRIPTION,
  paidMcpBtcInsightsBazaarExtensions,
  paidMcpToolResourceUrl,
  paidProductBazaarExtensions,
} from "../src/discovery";
import {
  DEFAULT_CDP_FACILITATOR_ENDPOINT,
  isAllowedFacilitatorEndpoint,
} from "../src/env";
import { proposedNetworkOverviewContract } from "../src/product";
import { validateBtcInsightsArguments } from "../src/tool-arguments";

const DISCOVERY_PAY_TO =
  "0x00000000000000000000000000000000000000aA" as `0x${string}`;

function discoveryGateConfig(): CdpRuntimeConfig {
  return {
    apiKeyId: "organizations/test/apiKeys/test-key-id",
    apiKeySecret: "test-secret",
    facilitatorEndpoint: "https://api.cdp.coinbase.com/platform/v2/x402",
    payToAddress: DISCOVERY_PAY_TO,
    network: NETWORK_BASE_SEPOLIA,
    price: "$0.001",
    productPrice: "$0.01",
    productEnabled: false,
    productDeliveryReady: false,
  };
}

function discoveryBtcRow(overrides: Partial<PaidRouteRow> = {}): PaidRouteRow {
  return {
    slug: "btc-insights",
    kind: "mcp",
    price: "$0.01",
    network: "eip155:84532",
    enabled: true,
    gatewayPath: "/registry/btc-insights/",
    sessionWindowSeconds: 3600,
    sessionCallCap: 10,
    sessionRateLimit: 10,
    requiredScope: "mcp-servers-restricted/btc-insights",
    ...overrides,
  };
}

function echoingPaymentServer(): x402ResourceServer {
  const requirements = [
    {
      scheme: "exact",
      network: "eip155:84532",
      asset: "0x036CbD99040fF1234567890abcdef036CbD99040",
      amount: "10000",
      payTo: DISCOVERY_PAY_TO,
      maxTimeoutSeconds: 300,
      extra: {},
    },
  ];
  return {
    async initialize() {},
    async buildPaymentRequirements() {
      return requirements;
    },
    async createPaymentRequiredResponse(
      _requirements: unknown,
      resource: unknown,
      error: unknown,
      extensions: unknown,
    ) {
      return {
        x402Version: 2,
        error,
        resource,
        accepts: requirements,
        extensions,
      };
    },
  } as unknown as x402ResourceServer;
}

describe("bazaar discovery metadata", () => {
  it("validates the proposed product bazaar extension and omits ping", () => {
    const product = paidProductBazaarExtensions();
    expect(product.bazaar).toBeTruthy();
    expect(validateDiscoveryExtension(product.bazaar).valid).toBe(true);

    const accepts = {
      scheme: "exact" as const,
      price: "$0.001",
      network: "eip155:8453" as const,
      payTo: "0x0000000000000000000000000000000000000001" as `0x${string}`,
    };
    const pingRoute = buildPaidPingRouteConfig(accepts)["GET /v1/paid/ping"];
    expect(pingRoute).not.toHaveProperty("extensions");
    expect(JSON.stringify(pingRoute)).not.toContain("bazaar");
    expect(JSON.stringify(pingRoute)).not.toContain("discoverable");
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
    expect(input.description).toBe(
      `${PAID_MCP_PER_CALL_PRICE_SENTENCE} ${paidMcpBazaarCatalogDescription(tool!)}`,
    );
    expect(input.description).not.toBe(tool?.description);
    expect(input.inputSchema).toEqual(tool?.inputSchema);
    expect(input.example).toEqual(tool?.example);
    expect(validateBtcInsightsArguments(tool!.name, tool!.example)).toBeNull();
    expect(
      paidMcpToolResourceUrl(
        "https://x402.rynocrypto.com/v1/paid/mcp/btc-insights",
        tool!.name,
      ),
    ).toBe(
      "https://x402.rynocrypto.com/v1/paid/mcp/btc-insights?tool=get_pool_hashrate",
    );
    expect(
      paidMcpToolResourceUrl(
        "https://worker.test/v1/paid/mcp/btc-insights?tool=other#ignored",
        "get_network_overview",
      ),
    ).toBe(
      "https://worker.test/v1/paid/mcp/btc-insights?tool=get_network_overview",
    );
    expect(bazaarExt.bazaar.schema).toBeTruthy();
  });

  it("declares an http POST JSON-RPC body on the bare btc-insights resource", () => {
    const tool = BTC_INSIGHTS_TOOLS.find(
      (entry) => entry.name === PAID_MCP_BTC_INSIGHTS_EXAMPLE_TOOL,
    );
    expect(tool?.example).toEqual({ currency_type: "BTC" });
    const extension = paidMcpBtcInsightsBareHttpBazaarExtensions();
    expect(validateDiscoveryExtension(extension.bazaar).valid).toBe(true);
    const input = extension.bazaar.info.input as {
      type?: string;
      method?: string;
      bodyType?: string;
      body?: Record<string, unknown>;
      toolName?: string;
    };
    const body = {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "get_pool_hashrate",
        arguments: { currency_type: "BTC" },
      },
    };
    expect(input).toEqual({
      type: "http",
      method: "POST",
      bodyType: "json",
      body,
    });
    expect(input.body).not.toEqual({ currency_type: "BTC" });
    expect(input.toolName).toBeUndefined();
    const schema = extension.bazaar.schema as unknown as {
      properties: {
        input: {
          properties: {
            type: { const: string };
            bodyType: { enum: string[] };
            body: {
              properties: {
                method: { const: string };
                params: {
                  example: {
                    name?: string;
                    arguments?: Record<string, unknown>;
                  } | null;
                  properties: {
                    name: { enum?: string[] };
                    arguments: { description?: string; example?: unknown };
                  };
                };
              };
            };
          };
          required: string[];
        };
        output: {
          properties: { example: Record<string, unknown> };
        };
      };
    };
    expect(schema.properties.input.properties.type.const).toBe("http");
    expect(schema.properties.input.properties.bodyType.enum).toEqual([
      "json",
      "form-data",
      "text",
    ]);
    expect(schema.properties.input.required).toEqual(
      expect.arrayContaining(["type", "method", "bodyType", "body"]),
    );
    expect(
      schema.properties.input.properties.body.properties.method.const,
    ).toBe("tools/call");
    expect(
      schema.properties.input.properties.body.properties.params.properties.name
        .enum,
    ).toContain("get_pool_hashrate");
    expect(
      schema.properties.input.properties.body.properties.params.example,
    ).toEqual({
      name: "get_pool_hashrate",
      arguments: { currency_type: "BTC" },
    });
    expect(
      schema.properties.input.properties.body.properties.params.properties
        .arguments.description,
    ).toBe(PAID_MCP_BARE_HTTP_ARGUMENTS_DESCRIPTION);
    expect(
      schema.properties.input.properties.body.properties.params.properties
        .arguments.example,
    ).toEqual({ currency_type: "BTC" });
    const output = extension.bazaar.info.output as {
      example?: {
        result?: {
          structuredContent?: { currency_type?: string; hashrate_5m?: number };
        };
      };
    };
    expect(output.example).toEqual(PAID_MCP_BARE_HTTP_OUTPUT_EXAMPLE);
    expect(output.example?.result?.structuredContent?.currency_type).toBe(
      "BTC",
    );
    expect(
      output.example?.result?.structuredContent?.hashrate_5m,
    ).toBeGreaterThan(0);
    const official = declareDiscoveryExtension({
      method: "POST",
      bodyType: "json",
      input: structuredClone(body),
      inputSchema: structuredClone(
        schema.properties.input.properties.body,
      ) as Record<string, unknown>,
      output: {
        example: structuredClone(output.example) as Record<string, unknown>,
        schema: structuredClone(
          schema.properties.output.properties.example,
        ) as Record<string, unknown>,
      },
    } as unknown as Parameters<typeof declareDiscoveryExtension>[0]);
    expect(extension).toEqual(official);
  });

  it("names every paid allowlist tool on the bare-URL bazaar entry", () => {
    const route = (
      paidRoutesJson as Array<{
        kind: string;
        slug: string;
        allowedTools: string[];
      }>
    ).find((entry) => entry.kind === "mcp" && entry.slug === "btc-insights");
    const allowed = route?.allowedTools ?? [];
    expect(decision6PaidAllowlistError(allowed)).toBeNull();
    expect(allowed.length).toBeGreaterThan(0);

    const extension = paidMcpBtcInsightsBareHttpBazaarExtensions();
    const validation = validateDiscoveryExtension(extension.bazaar);
    expect(validation.valid).toBe(true);
    const description = paidMcpBareHttpServerDescription();
    const params = (
      extension.bazaar.schema as unknown as {
        properties: {
          input: {
            properties: {
              body: {
                properties: {
                  params: {
                    example: {
                      name?: string;
                      arguments?: unknown;
                    } | null;
                    properties: {
                      name: { enum?: string[] };
                      arguments: { description?: string; example?: unknown };
                    };
                  };
                };
              };
            };
          };
        };
      }
    ).properties.input.properties.body.properties.params;

    expect(params.properties.name.enum).toEqual(allowed);
    expect(params.example).not.toBeNull();
    expect(allowed).toContain(params.example?.name);
    expect(params.example?.arguments).not.toBeNull();
    expect(params.properties.arguments.description).toBe(
      PAID_MCP_BARE_HTTP_ARGUMENTS_DESCRIPTION,
    );
    expect(params.properties.arguments.example).not.toBeNull();
    expect(description.startsWith("Use when")).toBe(false);
    expect(descriptionMentionsHiTool(description)).toBe(false);

    const output = extension.bazaar.info.output as {
      example?: {
        jsonrpc?: string;
        result?: { content?: Array<{ type?: string; text?: string }> };
      };
    };
    expect(output.example?.jsonrpc).toBe("2.0");
    expect(output.example?.result?.content?.length).toBeGreaterThan(0);
    expect(output.example?.result?.content?.[0]?.type).toBe("text");

    for (const name of allowed) {
      expect(params.properties.name.enum).toContain(name);
      expect(description).toContain(`${name}:`);
      const tool = BTC_INSIGHTS_TOOLS.find((entry) => entry.name === name);
      expect(tool).toBeTruthy();
      expect(description).toContain(paidMcpBazaarCatalogDescription(tool!));
    }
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
    expect(pingRoutes["GET /v1/paid/ping"]).not.toHaveProperty("extensions");
    expect(
      productRoutes["GET /v1/paid/insights/network-overview"].description,
    ).toBe(PAID_PRODUCT_DESCRIPTION);
    expect(
      productRoutes["GET /v1/paid/insights/network-overview"].extensions,
    ).toEqual(paidProductBazaarExtensions());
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

  it("402 JSON resource matches the PAYMENT-REQUIRED header for two tools", async () => {
    resetSessionCdpServerCacheForTests();
    const gate = createCdpSessionPaymentGate({
      config: discoveryGateConfig(),
      getServer: async () => echoingPaymentServer(),
    });
    for (const toolName of ["get_network_overview", "get_pool_hashrate"]) {
      const response = await gate.verifyOpeningPayment({
        request: new Request(
          `https://x402.rynocrypto.com/v1/paid/mcp/btc-insights?tool=${toolName}`,
          { method: "POST" },
        ),
        row: discoveryBtcRow(),
        requestId: `rid-${toolName}`,
        toolName,
      });
      expect(response).toBeInstanceOf(Response);
      const res = response as Response;
      expect(res.status).toBe(402);
      const header =
        res.headers.get("PAYMENT-REQUIRED") ||
        res.headers.get("payment-required");
      expect(header).toBeTruthy();
      const decoded = decodePaymentRequiredHeader(header!);
      const expectedUrl = `https://x402.rynocrypto.com/v1/paid/mcp/btc-insights?tool=${toolName}`;
      expect((decoded.resource as { url?: string }).url).toBe(expectedUrl);
      const body = (await res.json()) as {
        resource?: unknown;
        extensions?: { bazaar?: { info?: { input?: { toolName?: string } } } };
        accepts?: unknown;
      };
      expect(body.resource).toEqual(decoded.resource);
      expect(body.extensions?.bazaar).toEqual(
        (decoded.extensions as { bazaar?: unknown } | undefined)?.bazaar,
      );
      expect(body.extensions?.bazaar?.info?.input?.toolName).toBe(toolName);
      expect(Array.isArray(body.accepts)).toBe(true);
      expect(body.accepts).toEqual(decoded.accepts);
      const accepted = (body.accepts as Array<Record<string, unknown>>)[0];
      expect(accepted?.scheme).toBe("exact");
      expect(accepted?.amount).toBe("10000");
      expect(accepted?.payTo).toBe(DISCOVERY_PAY_TO);
    }

    const bare = await gate.verifyOpeningPayment({
      request: new Request(
        "https://x402.rynocrypto.com/v1/paid/mcp/btc-insights",
        { method: "POST" },
      ),
      row: discoveryBtcRow(),
      requestId: "rid-bare-http",
      toolName: "get_network_overview",
    });
    const bareRes = bare as Response;
    expect(bareRes.status).toBe(402);
    const bareHeader =
      bareRes.headers.get("PAYMENT-REQUIRED") ||
      bareRes.headers.get("payment-required");
    const bareDecoded = decodePaymentRequiredHeader(bareHeader!);
    expect((bareDecoded.resource as { url?: string }).url).toBe(
      "https://x402.rynocrypto.com/v1/paid/mcp/btc-insights",
    );
    const bareBody = (await bareRes.json()) as {
      resource?: { url?: string };
      extensions?: { bazaar?: { info?: { input?: { type?: string } } } };
    };
    expect(bareBody.resource?.url).toBe(
      "https://x402.rynocrypto.com/v1/paid/mcp/btc-insights",
    );
    expect(bareBody.extensions?.bazaar?.info?.input?.type).toBe("http");
    expect(bareBody.extensions?.bazaar).toEqual(
      (bareDecoded.extensions as { bazaar?: unknown } | undefined)?.bazaar,
    );

    const agent = await gate.verifyOpeningPayment({
      request: new Request("https://x402.rynocrypto.com/v1/paid/agent/demo", {
        method: "POST",
      }),
      row: discoveryBtcRow({
        kind: "agent",
        slug: "demo",
        gatewayPath: "/registry/demo/",
        requiredScope: "mcp-servers-restricted/demo",
      }),
      requestId: "rid-agent",
    });
    const agentRes = agent as Response;
    const agentBody = (await agentRes.json()) as {
      resource?: unknown;
      accepts?: { resource?: string };
    };
    expect(agentBody.accepts?.resource).toBe("/v1/paid/agent/demo");
    expect(agentBody.resource).toBeUndefined();
  });

  it("matches official declareDiscoveryExtension and facilitator bodies for sample tools", async () => {
    const verifyCalls: unknown[][] = [];
    const settleCalls: unknown[][] = [];
    const facilitator = {
      async getSupported() {
        return {
          kinds: [
            {
              x402Version: 2,
              scheme: "exact",
              network: NETWORK_BASE_SEPOLIA,
            },
          ],
          extensions: [],
          signers: {},
        };
      },
      async verify(...args: unknown[]) {
        verifyCalls.push(args);
        return {
          isValid: true,
          payer: "0x0000000000000000000000000000000000000001",
        };
      },
      async settle(...args: unknown[]) {
        settleCalls.push(args);
        return {
          success: true,
          transaction: `0x${"ab".repeat(32)}`,
          network: NETWORK_BASE_SEPOLIA,
          payer: "0x0000000000000000000000000000000000000001",
        };
      },
    };
    const server = new x402ResourceServer(facilitator)
      .register(NETWORK_BASE_SEPOLIA, new ExactEvmScheme())
      .registerExtension(bazaarResourceServerExtension);
    await server.initialize();
    const requirements = await server.buildPaymentRequirements({
      scheme: "exact",
      payTo: DISCOVERY_PAY_TO,
      price: "$0.01",
      network: NETWORK_BASE_SEPOLIA,
      maxTimeoutSeconds: 300,
    });
    const names = [
      "get_network_overview",
      "get_pool_hashrate",
      "get_braiins_spot_bars",
    ] as const;
    for (const name of names) {
      const tool = BTC_INSIGHTS_TOOLS.find((entry) => entry.name === name);
      expect(tool).toBeTruthy();
      const ours = paidMcpBtcInsightsBazaarExtensions(name);
      const outputExample = (
        ours.bazaar.info as {
          output?: { example?: Record<string, unknown> };
        }
      ).output?.example;
      expect(outputExample).toBeTruthy();
      const official = declareDiscoveryExtension({
        toolName: tool!.name,
        description: `${PAID_MCP_PER_CALL_PRICE_SENTENCE} ${paidMcpBazaarCatalogDescription(tool!)}`,
        transport: "streamable-http",
        inputSchema: structuredClone(tool!.inputSchema),
        example: structuredClone(tool!.example),
        output: {
          example: structuredClone(outputExample!),
        },
      });
      expect(ours).toEqual(official);
      const resource = {
        url: `https://x402.rynocrypto.com/v1/paid/mcp/btc-insights?tool=${name}`,
        description: paidMcpBtcInsightsDescription(),
        mimeType: "application/json",
      };
      const fromHelper = await server.createPaymentRequiredResponse(
        requirements,
        resource,
        PAID_MCP_PAYMENT_REQUIRED_ERROR,
        ours,
      );
      const fromOfficial = await server.createPaymentRequiredResponse(
        requirements,
        resource,
        PAID_MCP_PAYMENT_REQUIRED_ERROR,
        official,
      );
      const helperHeader = encodePaymentRequiredHeader(fromHelper);
      const officialHeader = encodePaymentRequiredHeader(fromOfficial);
      expect(helperHeader).toBe(officialHeader);
      const decoded = decodePaymentRequiredHeader(helperHeader);
      expect(decoded.x402Version).toBe(2);
      expect(decoded.error).toBe(PAID_MCP_PAYMENT_REQUIRED_ERROR);
      expect(decoded.resource).toEqual(resource);
      expect(decoded.accepts).toEqual(fromOfficial.accepts);
      expect(decoded.extensions).toEqual(fromOfficial.extensions);
    }

    const payload = {
      x402Version: 2,
      resource: {
        url: "https://x402.rynocrypto.com/v1/paid/mcp/btc-insights?tool=get_network_overview",
      },
      accepted: requirements[0],
      payload: { signature: "0x", authorization: {} },
    } as unknown as PaymentPayload;
    const extensions = paidMcpBtcInsightsBazaarExtensions(
      "get_network_overview",
    );
    await server.verifyPayment(payload, requirements[0]!, extensions, {
      request: { path: "/v1/paid/mcp/btc-insights", method: "POST" },
    });
    await server.settlePayment(payload, requirements[0]!, extensions, {
      request: { path: "/v1/paid/mcp/btc-insights", method: "POST" },
    });
    expect(verifyCalls).toHaveLength(1);
    expect(settleCalls).toHaveLength(1);
    expect(verifyCalls[0]).toHaveLength(2);
    expect(settleCalls[0]).toHaveLength(2);
    expect(verifyCalls[0]?.[0]).toBe(payload);
    expect(verifyCalls[0]?.[1]).toEqual(requirements[0]);
    expect(settleCalls[0]?.[1]).toEqual(requirements[0]);
    expect(JSON.stringify(verifyCalls[0])).not.toContain('"bazaar"');
    expect(JSON.stringify(settleCalls[0])).not.toContain('"bazaar"');
  });

  it("keeps bazaar catalog descriptions non-imperative and free of cross-tool names", () => {
    const toolNames = BTC_INSIGHTS_TOOLS.map((tool) => tool.name);
    expect(Object.keys(PAID_MCP_BAZAAR_CATALOG_DESCRIPTIONS).sort()).toEqual(
      [...toolNames].sort(),
    );
    expect(paidMcpChallengeResourceDescription(null)).toBe(
      `${PAID_MCP_PER_CALL_PRICE_SENTENCE} ${paidMcpBazaarCatalogDescription(
        BTC_INSIGHTS_TOOLS.find(
          (tool) => tool.name === PAID_MCP_BTC_INSIGHTS_EXAMPLE_TOOL,
        )!,
      )}`,
    );
    for (const tool of BTC_INSIGHTS_TOOLS) {
      const extension = paidMcpBtcInsightsBazaarExtensions(tool.name);
      const description = (
        extension.bazaar.info.input as { description?: string }
      ).description;
      expect(description).toBe(
        `${PAID_MCP_PER_CALL_PRICE_SENTENCE} ${paidMcpBazaarCatalogDescription(tool)}`,
      );
      expect(paidMcpChallengeResourceDescription(tool.name)).toBe(description);
      expect(description?.startsWith("Use when")).toBe(false);
      expect(description?.toLowerCase().startsWith("use when")).toBe(false);
      for (const other of toolNames) {
        if (other === tool.name) {
          continue;
        }
        expect(
          description?.includes(other),
          `${tool.name} bazaar description must not name ${other}`,
        ).toBe(false);
      }
      const output = extension.bazaar.info.output as {
        example?: unknown;
        schema?: unknown;
      };
      expect(output.schema).toBeUndefined();
      expect(output.example).toBeTruthy();
      // tools/list artifact text stays instructional
      expect(tool.description.startsWith("Use when")).toBe(true);
    }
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
