/**
 * Paid MCP catalog, per-tool Bazaar, validate-before-402, and metering.
 * Offline only: mock IdP, mock upstream, mock payment gate. No settle.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { encodePaymentSignatureHeader } from "@x402/core/http";
import type { PaymentPayload } from "@x402/core/types";
import { validateDiscoveryExtension } from "@x402/extensions/bazaar";
import paidRoutesJson from "../config/paid-routes.json";
import {
  BTC_INSIGHTS_TOOLS,
  type BtcInsightsTool,
} from "../src/btc-insights-tools";
import {
  paymentPayloadIdempotencyKey,
  paymentResourceAuthorizesOpening,
  paymentResourceBoundToSession,
  paymentResourceIsAllowlistedMcpTool,
  paymentResourceIsSessionToolUrl,
} from "../src/cdp-session-gate";
import {
  paidMcpBazaarCatalogDescription,
  paidMcpBtcInsightsBazaarExtensions,
  paidMcpToolResourceUrl,
} from "../src/discovery";
import { KeycloakClientCredentials } from "../src/idp/keycloak";
import { verifyLayerBJwt } from "../src/layer-b-jwt";
import {
  filterToolsSnapshot,
  localFreeMcpResponse,
} from "../src/mcp-free-responses";
import { validatePaidRoutes, type PaidRouteRow } from "../src/paid-routes";
import {
  descriptionMentionsHiTool,
  sanitizeDecision6Description,
} from "../../../scripts/lib/decision6-paid-tools.mjs";
import {
  createHeaderMockPaymentGate,
  handlePaidSessionRequest,
  resetFreeRateWindowForTests,
  resetIdpRemintRateWindowForTests,
  resetOpeningHopInflightForTests,
} from "../src/session-handler";
import { InMemorySessionStore, type SessionGrant } from "../src/session-store";
import {
  toolTakesNoArguments,
  validateBtcInsightsArguments,
} from "../src/tool-arguments";
import {
  CHARGE_ANY_DISPATCHED_CALL,
  UNCHARGED_FAILURE_CAP,
  refundableToolErrorCategory,
  setToolMeteringForTests,
} from "../src/tool-metering";
import {
  markPaidHopDispatched,
  type UpstreamForwarder,
} from "../src/upstream/types";
import {
  SESSION_CALLS_REMAINING_HEADER,
  SESSION_TOKEN_HEADER,
} from "../src/upstream/headers";

const SIGNING_KEY = "test-session-signing-key-not-a-secret-for-ci";
const PAYER = "eip155:84532:0x1111111111111111111111111111111111111111";
const TX = `tx:${"ab".repeat(32)}`;
const here = dirname(fileURLToPath(import.meta.url));

const NO_ARG_TOOLS = [
  "get_network_overview",
  "get_braiins_spot_orderbook",
  "get_braiins_spot_stats",
  "get_braiins_spot_settings",
] as const;

function btcRow(overrides: Partial<PaidRouteRow> = {}): PaidRouteRow {
  const table = validatePaidRoutes(paidRoutesJson);
  if (!table.ok) {
    throw new Error(table.errors.join("; "));
  }
  const row = table.rows.find(
    (candidate) =>
      candidate.kind === "mcp" && candidate.slug === "btc-insights",
  );
  if (!row) {
    throw new Error("btc-insights row missing");
  }
  return { ...row, enabled: true, ...overrides };
}

function toolByName(name: string): BtcInsightsTool {
  const tool = BTC_INSIGHTS_TOOLS.find((entry) => entry.name === name);
  if (!tool) {
    throw new Error(`missing tool ${name}`);
  }
  return tool;
}

function callBody(name: string, args: unknown, id: number = 1): string {
  return JSON.stringify({
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: { name, arguments: args },
  });
}

function requestFor(
  body: string,
  headers: Record<string, string> = {},
): Request {
  return new Request("https://worker.test/v1/paid/mcp/btc-insights", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      Accept: "application/json",
      "Mcp-Method": "tools/call",
      ...headers,
    },
    body,
  });
}

function mockIdp(): KeycloakClientCredentials {
  return new KeycloakClientCredentials({
    tokenUrl: "http://127.0.0.1:9/token",
    kind: "mcp",
    scope: "mcp-servers-restricted/btc-insights",
    clientSecret: "dummy",
    fetchImpl: async () =>
      new Response(
        JSON.stringify({ access_token: "kc-token", expires_in: 300 }),
        { status: 200 },
      ),
  });
}

function jsonUpstream(payload: unknown, status = 200): Response {
  return markPaidHopDispatched(
    new Response(JSON.stringify(payload), {
      status,
      headers: { "content-type": "application/json" },
    }),
  );
}

function validationError(message = "[validation] sma is not allowed"): unknown {
  return {
    jsonrpc: "2.0",
    id: 1,
    error: { code: -32602, message },
  };
}

function unavailableError(): unknown {
  return {
    jsonrpc: "2.0",
    id: 1,
    error: { code: -32000, message: "[unavailable] upstream timeout" },
  };
}

function successResult(): unknown {
  return {
    jsonrpc: "2.0",
    id: 1,
    result: { content: [{ type: "text", text: "ok" }] },
  };
}

type Harness = {
  store: InMemorySessionStore;
  forwards: number;
  settles: number;
  gate: ReturnType<typeof createHeaderMockPaymentGate>;
  row: PaidRouteRow;
  setUpstream: (payload: unknown, status?: number) => void;
  call: (
    name: string,
    args: unknown,
    headers?: Record<string, string>,
  ) => Promise<Response>;
  grantFor: (response: Response) => Promise<SessionGrant>;
};

function harness(overrides: Partial<PaidRouteRow> = {}): Harness {
  const store = new InMemorySessionStore();
  const row = btcRow({ sessionRateLimit: 100, ...overrides });
  let payload: unknown = successResult();
  let status = 200;
  let forwards = 0;
  let settles = 0;
  const inner = createHeaderMockPaymentGate();
  const gate = {
    ...inner,
    settleVerifiedPayment: async (
      input: Parameters<typeof inner.settleVerifiedPayment>[0],
    ) => {
      settles += 1;
      return inner.settleVerifiedPayment(input);
    },
  };
  const forwarder: UpstreamForwarder = {
    forward: async () => {
      forwards += 1;
      return jsonUpstream(payload, status);
    },
  };
  return {
    store,
    get forwards() {
      return forwards;
    },
    get settles() {
      return settles;
    },
    gate,
    row,
    setUpstream(next, nextStatus = 200) {
      payload = next;
      status = nextStatus;
    },
    async call(name, args, headers = {}) {
      const response = await handlePaidSessionRequest(
        requestFor(callBody(name, args), headers),
        "rid-catalog",
        {
          rows: [row],
          store,
          forwarder,
          idpFor: () => mockIdp(),
          paymentGate: gate,
          sessionSigningKey: SIGNING_KEY,
          allowFreeForward: false,
        },
      );
      if (!response) {
        throw new Error("handler returned null");
      }
      return response;
    },
    async grantFor(response) {
      const token = response.headers.get(SESSION_TOKEN_HEADER);
      if (!token) {
        throw new Error("missing session token");
      }
      const verified = await verifyLayerBJwt(token, SIGNING_KEY, {
        kind: "mcp",
        slug: "btc-insights",
        price: row.price,
      });
      if (!verified.ok) {
        throw new Error(verified.reason);
      }
      const grant = await store.getByJti(verified.claims.jti);
      if (!grant) {
        throw new Error("missing grant");
      }
      return grant;
    },
  };
}

function payHeader(idempotencyKey: string): Record<string, string> {
  return { "X-Mock-Payment": `${PAYER}|${TX}|${idempotencyKey}` };
}

describe("btc-insights synced catalog", () => {
  beforeEach(() => {
    resetFreeRateWindowForTests();
    resetOpeningHopInflightForTests();
    resetIdpRemintRateWindowForTests();
    setToolMeteringForTests();
  });

  afterEach(() => {
    setToolMeteringForTests();
  });

  it("matches the vendored tools/list artifact and the allowlist", () => {
    const artifact = JSON.parse(
      readFileSync(
        join(here, "../vendor/btc-insights-mcp-server/tools-list.json"),
        "utf8",
      ),
    ) as {
      tools: Array<
        BtcInsightsTool & { exampleArguments?: Record<string, unknown> }
      >;
    };
    const row = btcRow();
    expect(BTC_INSIGHTS_TOOLS.map((tool) => tool.name)).toEqual([
      ...(row.allowedTools ?? []),
    ]);
    expect(BTC_INSIGHTS_TOOLS).toHaveLength(8);
    const artifactByName = new Map(
      artifact.tools.map((tool) => [tool.name, tool] as const),
    );
    for (const tool of BTC_INSIGHTS_TOOLS) {
      const source = artifactByName.get(tool.name);
      const sourceExample = source?.example ?? source?.exampleArguments;
      expect(source, tool.name).toBeTruthy();
      // Decision 6: sellable snapshot strips HI tool-name cross-references.
      expect(tool.description).toBe(
        sanitizeDecision6Description(source?.description ?? ""),
      );
      expect(descriptionMentionsHiTool(tool.description)).toBe(false);
      expect(tool.description.startsWith("Use when")).toBe(true);
      expect(source?.inputSchema).toEqual(tool.inputSchema);
      expect(sourceExample).toEqual(tool.example);
      expect(source?.outputSchema).toEqual(tool.outputSchema);
      expect(tool.description.length).toBeGreaterThan(20);
    }
    const overviewProvenance = toolByName("get_network_overview").outputSchema
      ?.properties as
      | {
          provenance?: {
            properties?: { self_timestamped?: { type?: string } };
          };
        }
      | undefined;
    expect(
      overviewProvenance?.provenance?.properties?.self_timestamped?.type,
    ).toBe("boolean");
    const names = BTC_INSIGHTS_TOOLS.map((tool) => tool.name);
    expect(names).not.toContain("get_asset_status");
    expect(names).not.toContain("set_asset_maintenance");
    expect(names).not.toContain("get_network_hashrate");
    expect(names).not.toContain("get_hashprice");
    expect(
      NO_ARG_TOOLS.filter((name) => toolTakesNoArguments(toolByName(name))),
    ).toEqual([...NO_ARG_TOOLS]);
    expect(
      BTC_INSIGHTS_TOOLS.filter((tool) => !toolTakesNoArguments(tool)).length,
    ).toBe(BTC_INSIGHTS_TOOLS.length - NO_ARG_TOOLS.length);
  });

  it("publishes artifact schemas on tools/list and omits examples", async () => {
    const row = btcRow();
    const response = localFreeMcpResponse({
      method: "tools/list",
      body: { jsonrpc: "2.0", id: 1, method: "tools/list" },
      allowedTools: row.allowedTools,
      requestId: "rid-list",
      slug: "btc-insights",
    });
    const payload = (await response.json()) as {
      result?: {
        resultType?: string;
        ttlMs?: number;
        cacheScope?: string;
        tools?: Array<{
          name: string;
          description: string;
          inputSchema: {
            type?: string;
            properties?: Record<string, { type?: string; enum?: string[] }>;
            required?: string[];
          };
          outputSchema?: unknown;
          example?: unknown;
        }>;
      };
    };
    expect(payload.result?.resultType).toBe("complete");
    expect(payload.result?.ttlMs).toBe(3_600_000);
    expect(payload.result?.cacheScope).toBe("public");
    const tools = payload.result?.tools ?? [];
    expect(tools.map((tool) => tool.name)).toEqual(row.allowedTools);
    expect(filterToolsSnapshot(row.allowedTools)).toEqual(tools);
    const bars = tools.find((tool) => tool.name === "get_braiins_spot_bars");
    expect(bars?.description).toBe(
      toolByName("get_braiins_spot_bars").description,
    );
    expect(bars?.inputSchema.properties?.interval?.enum).toEqual([
      "OHLC_INTERVAL_5M",
      "OHLC_INTERVAL_15M",
      "OHLC_INTERVAL_1H",
      "OHLC_INTERVAL_4H",
      "OHLC_INTERVAL_1D",
    ]);
    expect(bars?.inputSchema.required).toEqual(["interval"]);
    expect(bars?.outputSchema).toBeTruthy();
    expect(bars).not.toHaveProperty("example");
    const pool = tools.find((tool) => tool.name === "get_pool_hashrate");
    expect(pool?.inputSchema.properties?.currency_type?.enum).toContain("BTC");
    const overview = tools.find((tool) => tool.name === "get_network_overview");
    expect(overview?.inputSchema.properties).toEqual({});
  });

  it("declares a valid per-tool bazaar block for every tools/list entry", () => {
    expect(CHARGE_ANY_DISPATCHED_CALL).toBe(false);
    expect(UNCHARGED_FAILURE_CAP).toBe(10);
    const allowedInputKeys = [
      "description",
      "example",
      "inputSchema",
      "toolName",
      "transport",
      "type",
    ];
    expect(NO_ARG_TOOLS).toHaveLength(4);
    for (const tool of BTC_INSIGHTS_TOOLS) {
      const extension = paidMcpBtcInsightsBazaarExtensions(tool.name);
      const validated = validateDiscoveryExtension(extension.bazaar);
      expect(validated.valid, `${tool.name} ${JSON.stringify(validated)}`).toBe(
        true,
      );
      const info = extension.bazaar.info as {
        input?: Record<string, unknown>;
        output?: {
          type?: string;
          example?: unknown;
          format?: unknown;
        };
      };
      expect(Object.keys(info).sort()).toEqual(["input", "output"]);
      const output = info.output as {
        type?: string;
        example?: unknown;
        format?: unknown;
      };
      expect(Object.keys(output).sort()).toEqual(["example", "type"]);
      expect(output.type).toBe("json");
      expect(output.format).toBeUndefined();
      expect(output.example).not.toBeNull();
      expect(typeof output.example).toBe("object");
      expect(Array.isArray(output.example)).toBe(false);
      const input = info.input ?? {};
      expect(Object.keys(input).sort()).toEqual(allowedInputKeys);
      expect(input.type).toBe("mcp");
      expect(input.toolName).toBe(tool.name);
      expect(input.description).toBe(paidMcpBazaarCatalogDescription(tool));
      expect(String(input.description).startsWith("Use when")).toBe(false);
      for (const other of BTC_INSIGHTS_TOOLS) {
        if (other.name === tool.name) {
          continue;
        }
        expect(
          String(input.description).includes(other.name),
          `${tool.name} bazaar description must not name ${other.name}`,
        ).toBe(false);
      }
      expect(input.transport).toBe("streamable-http");
      expect(input.inputSchema).toEqual(tool.inputSchema);
      expect(input.example).toEqual(tool.example);
      const inputSchema = input.inputSchema as {
        type?: string;
        properties?: Record<string, unknown>;
        required?: unknown;
        additionalProperties?: unknown;
      };
      expect(inputSchema.type).toBe("object");
      const schema = extension.bazaar.schema as {
        required?: string[];
        additionalProperties?: unknown;
        properties?: {
          input?: {
            additionalProperties?: boolean;
            required?: string[];
            properties?: Record<string, unknown>;
          };
        };
      };
      expect(schema.additionalProperties).toBeUndefined();
      expect(schema.required).toEqual(["input"]);
      const inputSchemaDecl = schema.properties?.input;
      expect(inputSchemaDecl?.additionalProperties).toBe(false);
      expect(inputSchemaDecl?.required).toEqual([
        "type",
        "toolName",
        "inputSchema",
      ]);
      expect(Object.keys(inputSchemaDecl?.properties ?? {}).sort()).toEqual(
        allowedInputKeys,
      );
      expect(inputSchemaDecl?.properties?.inputSchema).toEqual({
        type: "object",
      });
      const transportDecl = inputSchemaDecl?.properties?.transport as
        { enum?: string[] } | undefined;
      expect(transportDecl?.enum).toEqual(["streamable-http"]);
      const outputDecl = (
        schema.properties as {
          output?: {
            additionalProperties?: boolean;
            required?: string[];
            properties?: { example?: { type?: string } };
          };
        }
      ).output;
      expect(outputDecl?.additionalProperties).toBeUndefined();
      expect(outputDecl?.required).toEqual(["type"]);
      expect(outputDecl?.properties?.example?.type).toBe("object");
      const propertyCount = Object.keys(inputSchema.properties ?? {}).length;
      if (toolTakesNoArguments(tool)) {
        expect(propertyCount).toBe(0);
        expect(inputSchema.additionalProperties).toBe(false);
        expect(inputSchema.required).toEqual([]);
        expect((NO_ARG_TOOLS as readonly string[]).includes(tool.name)).toBe(
          true,
        );
      } else {
        expect(propertyCount).toBeGreaterThan(0);
      }
      expect(
        paidMcpToolResourceUrl(
          "https://x402.rynocrypto.com/v1/paid/mcp/btc-insights",
          tool.name,
        ),
      ).toBe(
        `https://x402.rynocrypto.com/v1/paid/mcp/btc-insights?tool=${tool.name}`,
      );
      expect(validateBtcInsightsArguments(tool.name, tool.example)).toBeNull();
    }
    const resourceUrls = BTC_INSIGHTS_TOOLS.map((tool) =>
      paidMcpToolResourceUrl(
        "https://x402.rynocrypto.com/v1/paid/mcp/btc-insights",
        tool.name,
      ),
    );
    expect(new Set(resourceUrls).size).toBe(BTC_INSIGHTS_TOOLS.length);
    expect(resourceUrls.every((url) => !url.includes("#"))).toBe(true);
  });

  it("returns 402 for every catalog example and 400 for bad arguments", async () => {
    const h = harness();
    for (const tool of BTC_INSIGHTS_TOOLS) {
      const unpaid = await h.call(tool.name, tool.example);
      expect(unpaid.status, tool.name).toBe(402);
      expect(h.forwards).toBe(0);
      expect(h.settles).toBe(0);
    }
    const bad = await h.call("get_braiins_spot_bars", {});
    expect(bad.status).toBe(400);
    const body = (await bad.json()) as {
      error?: { code?: number; data?: { fields?: string[]; hint?: string } };
    };
    expect(body.error?.code).toBe(-32602);
    expect(body.error?.data?.fields).toContain("interval");
    expect(body.error?.data?.hint).toContain("tools/list");
    expect(h.forwards).toBe(0);
    expect(h.settles).toBe(0);
  });

  it("rejects invalid arguments before payment on opening and session paths", async () => {
    const h = harness();
    const opening = await h.call(
      "get_braiins_spot_bars",
      { interval: "NOPE", extra: true },
      payHeader("pay-bad-open"),
    );
    expect(opening.status).toBe(400);
    const openingBody = (await opening.json()) as {
      error?: { data?: { fields?: string[] } };
    };
    expect(openingBody.error?.data?.fields).toEqual(
      expect.arrayContaining(["interval", "extra"]),
    );
    expect(h.forwards).toBe(0);
    expect(h.settles).toBe(0);
    expect(opening.headers.get(SESSION_TOKEN_HEADER)).toBeNull();

    const opened = await h.call(
      "get_network_overview",
      {},
      payHeader("pay-open-ok"),
    );
    expect(opened.status).toBe(200);
    const grant = await h.grantFor(opened);
    expect(grant.callCount).toBe(1);
    const token = opened.headers.get(SESSION_TOKEN_HEADER)!;
    const sessionBad = await h.call(
      "get_braiins_spot_bars",
      { interval: 1 },
      { [SESSION_TOKEN_HEADER]: token },
    );
    expect(sessionBad.status).toBe(400);
    const after = await h.store.getByJti(grant.jti);
    expect(after?.callCount).toBe(1);
    expect(after?.recentCallAtMs).toEqual(grant.recentCallAtMs);
    expect(h.settles).toBe(1);
  });

  it("binds only allowlisted mcp://tool resource URLs", () => {
    const allowed = btcRow().allowedTools ?? [];
    const payload = {
      resource: { url: "mcp://tool/get_network_overview" },
    } as PaymentPayload;
    expect(
      paymentResourceIsAllowlistedMcpTool(
        payload,
        allowed,
        "get_network_overview",
      ),
    ).toBe(true);
    expect(
      paymentResourceIsAllowlistedMcpTool(
        payload,
        allowed,
        "get_network_hashrate",
      ),
    ).toBe(false);
    expect(
      paymentResourceIsAllowlistedMcpTool(
        {
          resource: { url: "mcp://tool/get_network_hashrate" },
        } as PaymentPayload,
        allowed,
        "get_network_hashrate",
      ),
    ).toBe(false);
    expect(paymentResourceIsAllowlistedMcpTool(payload, allowed, null)).toBe(
      false,
    );
    expect(
      paymentResourceIsAllowlistedMcpTool(
        { resource: { url: "mcp://tool/not_a_tool" } } as PaymentPayload,
        allowed,
        "not_a_tool",
      ),
    ).toBe(false);
    expect(
      paymentResourceIsAllowlistedMcpTool(
        {
          resource: { url: "mcp://tool/get_pool_hashrate/extra" },
        } as PaymentPayload,
        allowed,
        "get_pool_hashrate",
      ),
    ).toBe(false);
    const sessionUrl = "https://worker.test/v1/paid/mcp/btc-insights";
    const sessionPath = "/v1/paid/mcp/btc-insights";
    expect(
      paymentResourceBoundToSession(
        {
          resource: { url: sessionUrl },
        } as PaymentPayload,
        sessionUrl,
        sessionPath,
      ),
    ).toBe(true);
    const hashed = {
      resource: { url: `${sessionUrl}#get_network_overview` },
    } as PaymentPayload;
    expect(paymentResourceBoundToSession(hashed, sessionUrl, sessionPath)).toBe(
      false,
    );
    expect(
      paymentResourceIsSessionToolUrl(
        hashed,
        sessionUrl,
        sessionPath,
        allowed,
        "get_network_overview",
      ),
    ).toBe(true);
    expect(
      paymentResourceIsSessionToolUrl(
        hashed,
        sessionUrl,
        sessionPath,
        allowed,
        "get_network_hashrate",
      ),
    ).toBe(false);
    expect(
      paymentResourceAuthorizesOpening({
        paymentPayload: hashed,
        resourceUrl: sessionUrl,
        resourcePath: sessionPath,
        toolName: "get_network_overview",
        allowedTools: allowed,
        perToolResource: true,
      }),
    ).toBe(true);
    expect(
      paymentResourceAuthorizesOpening({
        paymentPayload: hashed,
        resourceUrl: sessionUrl,
        resourcePath: sessionPath,
        toolName: "get_network_hashrate",
        allowedTools: allowed,
        perToolResource: true,
      }),
    ).toBe(false);
    expect(
      paymentResourceAuthorizesOpening({
        paymentPayload: {
          resource: { url: sessionUrl },
        } as PaymentPayload,
        resourceUrl: sessionUrl,
        resourcePath: sessionPath,
        toolName: "get_pool_hashrate",
        allowedTools: allowed,
        perToolResource: true,
      }),
    ).toBe(true);
    const queried = {
      resource: { url: `${sessionUrl}?tool=get_network_overview` },
    } as PaymentPayload;
    expect(
      paymentResourceBoundToSession(queried, sessionUrl, sessionPath),
    ).toBe(false);
    expect(
      paymentResourceAuthorizesOpening({
        paymentPayload: queried,
        resourceUrl: sessionUrl,
        resourcePath: sessionPath,
        toolName: "get_network_overview",
        allowedTools: allowed,
        perToolResource: true,
      }),
    ).toBe(true);
    expect(
      paymentResourceAuthorizesOpening({
        paymentPayload: queried,
        resourceUrl: sessionUrl,
        resourcePath: sessionPath,
        toolName: "get_pool_hashrate",
        allowedTools: allowed,
        perToolResource: true,
      }),
    ).toBe(false);
    expect(
      paymentResourceAuthorizesOpening({
        paymentPayload: {
          resource: {
            url: `${sessionUrl}?tool=get_network_overview&extra=1`,
          },
        } as PaymentPayload,
        resourceUrl: sessionUrl,
        resourcePath: sessionPath,
        toolName: "get_network_overview",
        allowedTools: allowed,
        perToolResource: true,
      }),
    ).toBe(false);
  });

  it("normalizes absent and null arguments to {} before payment", async () => {
    expect(
      validateBtcInsightsArguments("get_network_overview", undefined),
    ).toBeNull();
    expect(
      validateBtcInsightsArguments("get_network_overview", null),
    ).toBeNull();
    for (const args of [undefined, null, {}] as const) {
      expect(
        validateBtcInsightsArguments("get_braiins_spot_bars", args)?.fields,
      ).toContain("interval");
    }
    for (const args of ["OHLC_INTERVAL_1H", ["OHLC_INTERVAL_1H"], 1]) {
      const failure = validateBtcInsightsArguments(
        "get_braiins_spot_bars",
        args,
      );
      expect(failure?.fields).toEqual(["arguments"]);
      expect(failure?.message).toBe("arguments must be an object");
    }
    expect(
      validateBtcInsightsArguments("get_network_hashrate", {
        sma: "30D",
      })?.fields,
    ).toContain("name");

    const h = harness();
    const unpaidOverview = await h.call("get_network_overview", null);
    expect(unpaidOverview.status).toBe(402);
    const paidOverview = await h.call(
      "get_network_overview",
      null,
      payHeader("pay-null-args"),
    );
    expect(paidOverview.status).toBe(200);
    expect(h.forwards).toBe(1);

    const forms: Array<{ id: number; params: Record<string, unknown> }> = [
      { id: 11, params: { name: "get_braiins_spot_bars" } },
      {
        id: 12,
        params: { name: "get_braiins_spot_bars", arguments: null },
      },
      { id: 13, params: { name: "get_braiins_spot_bars", arguments: {} } },
      {
        id: 14,
        params: {
          name: "get_braiins_spot_bars",
          arguments: "OHLC_INTERVAL_1H",
        },
      },
      {
        id: 15,
        params: {
          name: "get_braiins_spot_bars",
          arguments: ["OHLC_INTERVAL_1H"],
        },
      },
      { id: 16, params: { name: "get_braiins_spot_bars", arguments: 1 } },
    ];
    for (const form of forms) {
      const response = await handlePaidSessionRequest(
        requestFor(
          JSON.stringify({
            jsonrpc: "2.0",
            id: form.id,
            method: "tools/call",
            params: form.params,
          }),
        ),
        `rid-args-${form.id}`,
        {
          rows: [h.row],
          store: h.store,
          forwarder: {
            forward: async () => {
              throw new Error("arguments must be rejected before forward");
            },
          },
          idpFor: () => mockIdp(),
          paymentGate: h.gate,
          sessionSigningKey: SIGNING_KEY,
          allowFreeForward: false,
        },
      );
      expect(response?.status, String(form.id)).toBe(400);
      const body = (await response?.json()) as {
        jsonrpc?: string;
        id?: number;
        error?: {
          code?: number;
          message?: string;
          data?: { fields?: string[] };
        };
      };
      expect(body.jsonrpc).toBe("2.0");
      expect(body.id).toBe(form.id);
      expect(body.error?.code).toBe(-32602);
      if (form.id <= 13) {
        expect(body.error?.data?.fields).toContain("interval");
      } else {
        expect(body.error?.message).toBe("arguments must be an object");
      }
      expect(response?.headers.get("PAYMENT-REQUIRED")).toBeNull();
    }
    expect(h.settles).toBe(1);
  });

  it("replays a paid grant when the signature resource is the advertised mcp tool URL", async () => {
    const row = btcRow({ sessionRateLimit: 100 });
    const store = new InMemorySessionStore();
    const payerAddr = "0x1111111111111111111111111111111111111111";
    const paymentPayload = {
      x402Version: 2,
      resource: { url: "mcp://tool/get_network_overview" },
      accepted: {
        scheme: "exact",
        network: row.network,
        amount: "10000",
      },
      payload: {
        signature: "0x",
        authorization: {
          from: payerAddr,
          to: "0x00000000000000000000000000000000000000aa",
          value: "10000",
          validAfter: "0",
          validBefore: "9999999999",
          nonce: "0xmcpreplay01",
        },
      },
    } as unknown as PaymentPayload;
    const idem = await paymentPayloadIdempotencyKey(paymentPayload);
    await store.put({
      jti: "jti-mcp-replay",
      token: "",
      settleRef: TX,
      payer: `${row.network}:${payerAddr}`,
      slug: "btc-insights",
      kind: "mcp",
      price: row.price,
      idempotencyKey: idem,
      expiresAtMs: Date.now() + 60_000,
      callCap: 10,
      rateLimit: 100,
      grantId: "g-mcp-replay",
    });
    const inner = createHeaderMockPaymentGate();
    let verifies = 0;
    const gate = {
      ...inner,
      verifyOpeningPayment: async (
        input: Parameters<typeof inner.verifyOpeningPayment>[0],
      ) => {
        verifies += 1;
        return inner.verifyOpeningPayment(input);
      },
    };
    let forwards = 0;
    const forwarder: UpstreamForwarder = {
      forward: async () => {
        forwards += 1;
        return jsonUpstream(successResult());
      },
    };
    const deps = {
      rows: [row],
      store,
      forwarder,
      idpFor: () => mockIdp(),
      paymentGate: gate,
      sessionSigningKey: SIGNING_KEY,
      allowFreeForward: false,
    };
    const signature = encodePaymentSignatureHeader(paymentPayload as never);
    const unknownTool = {
      ...paymentPayload,
      resource: { url: "mcp://tool/not_a_tool" },
    } as unknown as PaymentPayload;
    const rejected = await handlePaidSessionRequest(
      requestFor(callBody("get_network_overview", {}), {
        "PAYMENT-SIGNATURE": encodePaymentSignatureHeader(unknownTool as never),
      }),
      "rid-mcp-replay-reject",
      deps,
    );
    expect(rejected?.status).toBe(402);
    expect(verifies).toBe(1);
    expect(forwards).toBe(0);
    expect((await store.getByJti("jti-mcp-replay"))?.callCount).toBe(0);

    const otherTool = await handlePaidSessionRequest(
      requestFor(callBody("get_pool_hashrate", { currency_type: "BTC" }), {
        "PAYMENT-SIGNATURE": signature,
      }),
      "rid-mcp-replay-other-tool",
      deps,
    );
    expect(otherTool?.status).toBe(402);
    expect(verifies).toBe(2);
    expect(forwards).toBe(0);
    expect((await store.getByJti("jti-mcp-replay"))?.callCount).toBe(0);

    const httpPayload = {
      ...paymentPayload,
      resource: { url: "https://worker.test/v1/paid/mcp/btc-insights" },
    } as unknown as PaymentPayload;
    const httpReplay = await handlePaidSessionRequest(
      requestFor(callBody("get_pool_hashrate", { currency_type: "BTC" }), {
        "PAYMENT-SIGNATURE": encodePaymentSignatureHeader(httpPayload as never),
      }),
      "rid-mcp-replay-http",
      deps,
    );
    expect(httpReplay?.status).toBe(200);
    expect(verifies).toBe(2);
    expect(forwards).toBe(1);
    expect((await store.getByJti("jti-mcp-replay"))?.callCount).toBe(1);

    const replayed = await handlePaidSessionRequest(
      requestFor(callBody("get_network_overview", {}), {
        "PAYMENT-SIGNATURE": signature,
      }),
      "rid-mcp-replay",
      deps,
    );
    expect(replayed?.status).toBe(200);
    expect(verifies).toBe(2);
    expect(forwards).toBe(2);
    expect(replayed?.headers.get(SESSION_TOKEN_HEADER)).toBeTruthy();
    expect((await store.getByJti("jti-mcp-replay"))?.callCount).toBe(2);
  });

  it("replays a paid grant only for the tool named in the https fragment", async () => {
    const row = btcRow({ sessionRateLimit: 100 });
    const store = new InMemorySessionStore();
    const payerAddr = "0x1111111111111111111111111111111111111111";
    const sessionUrl = "https://worker.test/v1/paid/mcp/btc-insights";
    const paymentPayload = {
      x402Version: 2,
      resource: { url: `${sessionUrl}#get_network_overview` },
      accepted: {
        scheme: "exact",
        network: row.network,
        amount: "10000",
      },
      payload: {
        signature: "0x",
        authorization: {
          from: payerAddr,
          to: "0x00000000000000000000000000000000000000aa",
          value: "10000",
          validAfter: "0",
          validBefore: "9999999999",
          nonce: "0xhttpsfrag01",
        },
      },
    } as unknown as PaymentPayload;
    const idem = await paymentPayloadIdempotencyKey(paymentPayload);
    await store.put({
      jti: "jti-https-frag",
      token: "",
      settleRef: TX,
      payer: `${row.network}:${payerAddr}`,
      slug: "btc-insights",
      kind: "mcp",
      price: row.price,
      idempotencyKey: idem,
      expiresAtMs: Date.now() + 60_000,
      callCap: 10,
      rateLimit: 100,
      grantId: "g-https-frag",
    });
    const inner = createHeaderMockPaymentGate();
    let verifies = 0;
    const gate = {
      ...inner,
      verifyOpeningPayment: async (
        input: Parameters<typeof inner.verifyOpeningPayment>[0],
      ) => {
        verifies += 1;
        return inner.verifyOpeningPayment(input);
      },
    };
    let forwards = 0;
    const forwarder: UpstreamForwarder = {
      forward: async () => {
        forwards += 1;
        return jsonUpstream(successResult());
      },
    };
    const deps = {
      rows: [row],
      store,
      forwarder,
      idpFor: () => mockIdp(),
      paymentGate: gate,
      sessionSigningKey: SIGNING_KEY,
      allowFreeForward: false,
    };
    const signature = encodePaymentSignatureHeader(paymentPayload as never);
    const otherTool = await handlePaidSessionRequest(
      requestFor(callBody("get_pool_hashrate", { currency_type: "BTC" }), {
        "PAYMENT-SIGNATURE": signature,
      }),
      "rid-https-frag-other",
      deps,
    );
    expect(otherTool?.status).toBe(402);
    expect(verifies).toBe(1);
    expect(forwards).toBe(0);
    expect((await store.getByJti("jti-https-frag"))?.callCount).toBe(0);

    const sameTool = await handlePaidSessionRequest(
      requestFor(callBody("get_network_overview", {}), {
        "PAYMENT-SIGNATURE": signature,
      }),
      "rid-https-frag-same",
      deps,
    );
    expect(sameTool?.status).toBe(200);
    expect(verifies).toBe(1);
    expect(forwards).toBe(1);
    expect((await store.getByJti("jti-https-frag"))?.callCount).toBe(1);
  });

  it("rejects replaying a ?tool= payment against a different tool", async () => {
    const row = btcRow({ sessionRateLimit: 100 });
    const store = new InMemorySessionStore();
    const payerAddr = "0x1111111111111111111111111111111111111111";
    const sessionUrl = "https://worker.test/v1/paid/mcp/btc-insights";
    const paymentPayload = {
      x402Version: 2,
      resource: { url: `${sessionUrl}?tool=get_network_overview` },
      accepted: {
        scheme: "exact",
        network: row.network,
        amount: "10000",
      },
      payload: {
        signature: "0x",
        authorization: {
          from: payerAddr,
          to: "0x00000000000000000000000000000000000000aa",
          value: "10000",
          validAfter: "0",
          validBefore: "9999999999",
          nonce: "0xquerytool01",
        },
      },
    } as unknown as PaymentPayload;
    const idem = await paymentPayloadIdempotencyKey(paymentPayload);
    await store.put({
      jti: "jti-query-tool",
      token: "",
      settleRef: TX,
      payer: `${row.network}:${payerAddr}`,
      slug: "btc-insights",
      kind: "mcp",
      price: row.price,
      idempotencyKey: idem,
      expiresAtMs: Date.now() + 60_000,
      callCap: 10,
      rateLimit: 100,
      grantId: "g-query-tool",
    });
    const inner = createHeaderMockPaymentGate();
    const gate = {
      ...inner,
      verifyOpeningPayment: async (
        input: Parameters<typeof inner.verifyOpeningPayment>[0],
      ) => inner.verifyOpeningPayment(input),
    };
    let forwards = 0;
    const forwarder: UpstreamForwarder = {
      forward: async () => {
        forwards += 1;
        return jsonUpstream(successResult());
      },
    };
    const deps = {
      rows: [row],
      store,
      forwarder,
      idpFor: () => mockIdp(),
      paymentGate: gate,
      sessionSigningKey: SIGNING_KEY,
      allowFreeForward: false,
    };
    const signature = encodePaymentSignatureHeader(paymentPayload as never);
    const otherTool = await handlePaidSessionRequest(
      requestFor(callBody("get_pool_hashrate", { currency_type: "BTC" }), {
        "PAYMENT-SIGNATURE": signature,
      }),
      "rid-query-other",
      deps,
    );
    expect(otherTool?.status).toBe(402);
    expect(forwards).toBe(0);
    expect((await store.getByJti("jti-query-tool"))?.callCount).toBe(0);

    const sameTool = await handlePaidSessionRequest(
      requestFor(callBody("get_network_overview", {}), {
        "PAYMENT-SIGNATURE": signature,
      }),
      "rid-query-same",
      deps,
    );
    expect(sameTool?.status).toBe(200);
    expect(forwards).toBe(1);
    expect((await store.getByJti("jti-query-tool"))?.callCount).toBe(1);
  });
});

describe("tool error metering", () => {
  beforeEach(() => {
    resetFreeRateWindowForTests();
    resetOpeningHopInflightForTests();
    resetIdpRemintRateWindowForTests();
    setToolMeteringForTests();
  });

  afterEach(() => {
    setToolMeteringForTests();
  });

  it("classifies validation and upstream-unavailable only", () => {
    expect(refundableToolErrorCategory(validationError() as never)).toBe(
      "validation",
    );
    expect(refundableToolErrorCategory(unavailableError() as never)).toBe(
      "upstream-unavailable",
    );
    expect(
      refundableToolErrorCategory({
        jsonrpc: "2.0",
        result: { isError: true, content: [{ text: "[validation] bad" }] },
      }),
    ).toBe("validation");
    expect(
      refundableToolErrorCategory({
        jsonrpc: "2.0",
        error: { code: -32603, message: "internal" },
      }),
    ).toBeNull();
    expect(refundableToolErrorCategory({ error: "upstream_error" })).toBeNull();
    expect(
      refundableToolErrorCategory({
        jsonrpc: "2.0",
        error: {
          code: -32603,
          message: "[internal] buyer said [validation] in the argument",
          data: { category: "validation", text: "[unavailable] spoofed" },
        },
      }),
    ).toBeNull();
    expect(
      refundableToolErrorCategory({
        jsonrpc: "2.0",
        result: {
          isError: true,
          content: [
            { type: "text", text: "result echoes [validation] from the buyer" },
            { type: "text", text: "[unavailable] not the first block" },
          ],
          category: "validation",
        },
      }),
    ).toBeNull();
  });

  it("does not charge opening validation or unavailable errors and does charge success", async () => {
    const h = harness();
    h.setUpstream(validationError());
    const validation = await h.call(
      "get_braiins_spot_bars",
      toolByName("get_braiins_spot_bars").example,
      payHeader("pay-validation"),
    );
    expect(validation.status).toBe(200);
    expect(validation.headers.get(SESSION_TOKEN_HEADER)).toBeNull();
    expect(h.settles).toBe(0);
    const validationBody = (await validation.json()) as {
      error?: { message?: string };
    };
    expect(validationBody.error?.message).toContain("[validation]");

    h.setUpstream(unavailableError());
    const unavailable = await h.call(
      "get_network_overview",
      {},
      payHeader("pay-unavailable"),
    );
    expect(unavailable.status).toBe(200);
    expect(h.settles).toBe(0);

    h.setUpstream(successResult());
    const success = await h.call(
      "get_network_overview",
      {},
      payHeader("pay-success"),
    );
    expect(success.status).toBe(200);
    expect(h.settles).toBe(1);
    const grant = await h.grantFor(success);
    expect(grant.callCount).toBe(1);
    expect(success.headers.get(SESSION_CALLS_REMAINING_HEADER)).toBe("9");
  });

  it("does not charge session validation or unavailable errors and does charge success", async () => {
    const h = harness();
    const opened = await h.call(
      "get_network_overview",
      {},
      payHeader("pay-session"),
    );
    const token = opened.headers.get(SESSION_TOKEN_HEADER)!;
    const headers = { [SESSION_TOKEN_HEADER]: token };
    const before = await h.grantFor(opened);

    h.setUpstream(validationError());
    const validation = await h.call(
      "get_braiins_spot_bars",
      toolByName("get_braiins_spot_bars").example,
      headers,
    );
    expect(validation.status).toBe(200);
    expect(validation.headers.get(SESSION_CALLS_REMAINING_HEADER)).toBe("9");
    let grant = await h.store.getByJti(before.jti);
    expect(grant?.callCount).toBe(1);
    expect(grant?.recentCallAtMs.length).toBe(2);
    expect(grant?.unchargedFailureCount).toBe(1);

    h.setUpstream(unavailableError());
    const unavailable = await h.call("get_network_overview", {}, headers);
    expect(unavailable.status).toBe(200);
    grant = await h.store.getByJti(before.jti);
    expect(grant?.callCount).toBe(1);
    expect(grant?.unchargedFailureCount).toBe(2);
    expect(grant?.recentCallAtMs.length).toBe(3);

    h.setUpstream(successResult());
    const success = await h.call("get_network_overview", {}, headers);
    expect(success.status).toBe(200);
    expect(success.headers.get(SESSION_CALLS_REMAINING_HEADER)).toBe("8");
    grant = await h.store.getByJti(before.jti);
    expect(grant?.callCount).toBe(2);
    expect(grant?.unchargedFailureCount).toBe(2);

    h.setUpstream({
      jsonrpc: "2.0",
      id: 1,
      error: { code: -32603, message: "internal" },
    });
    const internal = await h.call("get_network_overview", {}, headers);
    expect(internal.status).toBe(200);
    grant = await h.store.getByJti(before.jti);
    expect(grant?.callCount).toBe(3);
    expect(h.settles).toBe(1);
  });

  it("charges refundable failures after the uncharged cap on both paths", async () => {
    const opening = harness();
    opening.setUpstream(validationError());
    const example = toolByName("get_braiins_spot_bars").example;
    for (let i = 0; i < UNCHARGED_FAILURE_CAP; i += 1) {
      const response = await opening.call(
        "get_braiins_spot_bars",
        example,
        payHeader("pay-cap"),
      );
      expect(response.status).toBe(200);
    }
    expect(opening.settles).toBe(0);
    const charged = await opening.call(
      "get_braiins_spot_bars",
      example,
      payHeader("pay-cap"),
    );
    expect(charged.status).toBe(200);
    expect(opening.settles).toBe(1);
    const grant = await opening.grantFor(charged);
    expect(grant.callCount).toBe(1);
    expect(grant.unchargedFailureCount).toBe(UNCHARGED_FAILURE_CAP);

    const session = harness();
    const opened = await session.call(
      "get_network_overview",
      {},
      payHeader("pay-session-cap"),
    );
    const token = opened.headers.get(SESSION_TOKEN_HEADER)!;
    const headers = { [SESSION_TOKEN_HEADER]: token };
    session.setUpstream(unavailableError());
    for (let i = 0; i < UNCHARGED_FAILURE_CAP; i += 1) {
      const response = await session.call("get_network_overview", {}, headers);
      expect(response.status).toBe(200);
      expect(response.headers.get(SESSION_CALLS_REMAINING_HEADER)).toBe("9");
    }
    const over = await session.call("get_network_overview", {}, headers);
    expect(over.status).toBe(200);
    expect(over.headers.get(SESSION_CALLS_REMAINING_HEADER)).toBe("8");
    const after = await session.store.getByJti(
      (await session.grantFor(opened)).jti,
    );
    expect(after?.callCount).toBe(2);
    expect(after?.unchargedFailureCount).toBe(UNCHARGED_FAILURE_CAP);
    expect(after?.recentCallAtMs.length).toBe(UNCHARGED_FAILURE_CAP + 2);
  });

  it("keeps ten successful calls when invalid arguments are interleaved", async () => {
    const h = harness({ sessionRateLimit: 10, sessionCallCap: 10 });
    const opened = await h.call(
      "get_network_overview",
      {},
      payHeader("pay-interleave"),
    );
    const token = opened.headers.get(SESSION_TOKEN_HEADER)!;
    const headers = { [SESSION_TOKEN_HEADER]: token };
    for (let i = 0; i < 9; i += 1) {
      const bad = await h.call(
        "get_braiins_spot_bars",
        { interval: "NOPE" },
        headers,
      );
      expect(bad.status).toBe(400);
      const ok = await h.call("get_network_overview", {}, headers);
      expect(ok.status).toBe(200);
    }
    const capped = await h.call("get_network_overview", {}, headers);
    expect(capped.status).toBe(402);
    const body = (await capped.json()) as { reason?: string };
    expect(body.reason).toBe("session_call_cap_reached");
    const grant = await h.grantFor(opened);
    expect(grant.callCount).toBe(10);
  });

  it("charges refundable errors when CHARGE_ANY_DISPATCHED_CALL is on", async () => {
    setToolMeteringForTests({ chargeAnyDispatchedCall: true });
    const h = harness();
    h.setUpstream(validationError());
    const opening = await h.call(
      "get_network_overview",
      {},
      payHeader("pay-charge-any"),
    );
    expect(opening.status).toBe(200);
    expect(h.settles).toBe(1);
    const grant = await h.grantFor(opening);
    expect(grant.callCount).toBe(1);
    const token = opening.headers.get(SESSION_TOKEN_HEADER)!;
    const session = await h.call(
      "get_network_overview",
      {},
      {
        [SESSION_TOKEN_HEADER]: token,
      },
    );
    expect(session.status).toBe(200);
    const after = await h.store.getByJti(grant.jti);
    expect(after?.callCount).toBe(2);
    expect(after?.unchargedFailureCount ?? 0).toBe(0);
  });
});
