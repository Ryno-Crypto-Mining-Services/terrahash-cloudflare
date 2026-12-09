/**
 * Proposed first paid product slice — Option B contract fixture (TA-214 / TA-217).
 *
 * Owner of useful data: btc-insights-mcp-server capability `get_network_overview`
 * (shared builder TA-212; Worker offline/mocked delivery TA-217). Canonical ledger:
 * terrahash-autopilot `packages/entitlement` (CDP settle evidence adapter).
 * Worker emits settle-evidence wire for Autopilot `from_facilitator_receipt`.
 *
 * This Worker must not invent an independent ledger or mint MG JWTs for CDP.
 * Settle registration opens only with dual TA-221 flags; stale/unavailable →
 * handler ≥400 cancels settle.
 */

import {
  PAID_PRODUCT_DESCRIPTION,
  PAID_PRODUCT_OUTPUT_EXAMPLE,
  paidProductBazaarExtensions,
} from "./discovery";
import {
  DEFAULT_PRODUCT_PRICE,
  NETWORK_BASE_SEPOLIA,
  PAID_PRODUCT_PATH,
  PAID_PRODUCT_ROUTE,
} from "./env";

export type ProposedProductContract = {
  status: "proposed";
  resourceId: "btc.network_overview";
  method: "GET";
  path: typeof PAID_PRODUCT_PATH;
  routeKey: typeof PAID_PRODUCT_ROUTE;
  buyer: string;
  problem: string;
  inputSchema: { type: "object"; properties: Record<string, never> };
  outputExample: typeof PAID_PRODUCT_OUTPUT_EXAMPLE;
  description: string;
  priceProposal: {
    amount: typeof DEFAULT_PRODUCT_PRICE;
    currency: "USD";
    asset: "USDC";
    network: typeof NETWORK_BASE_SEPOLIA;
    recipientBinding: "Worker pay-to binding aliases";
    /** Founder Decision 1 (2026-11-18): $0.01 Sepolia intro approved. */
    approved: true;
    note: string;
  };
  upstream: {
    repo: "btc-insights-mcp-server";
    capability: "get_network_overview";
    provider: "public-chain";
    licenseCommercialRedistribution: "option-b-public-chain-slice";
  };
  entitlement: {
    owner: "terrahash-autopilot/packages/entitlement";
    /** Worker emits settle-evidence wire for Autopilot from_facilitator_receipt. */
    cdpAdapter: "worker-evidence-mapper-ready";
    mgPaymentContext: "not used for CDP Path B";
  };
  failurePolicy: {
    unpaid: "402 Payment Required";
    invalidPayment: "402 / reject without delivery";
    originMissing: "503 without settlement registration";
    upstreamStaleOrUnavailable: "handler >=400 cancels settle; no charge";
    paidButUndelivered: "cancel settle when handler fails (middleware semantics)";
    settleUnknown: "Autopilot reconciliation; no automatic recharge";
    refund: "no automated refund; escalate to operator";
  };
  bazaarExtensions: ReturnType<typeof paidProductBazaarExtensions>;
};

export function proposedNetworkOverviewContract(): ProposedProductContract {
  return {
    status: "proposed",
    resourceId: "btc.network_overview",
    method: "GET",
    path: PAID_PRODUCT_PATH,
    routeKey: PAID_PRODUCT_ROUTE,
    buyer:
      "Agentic buyers paying USDC on Base for a bounded Bitcoin network snapshot",
    problem:
      "Need a deterministic, non-LLM mining-network overview without opening the full MCP surface",
    inputSchema: { type: "object", properties: {} },
    outputExample: PAID_PRODUCT_OUTPUT_EXAMPLE,
    description: PAID_PRODUCT_DESCRIPTION,
    priceProposal: {
      amount: DEFAULT_PRODUCT_PRICE,
      currency: "USD",
      asset: "USDC",
      network: NETWORK_BASE_SEPOLIA,
      recipientBinding: "Worker pay-to binding aliases",
      approved: true,
      note: "Founder-approved $0.01 intro (Decision 1 / broader GO Q2). Distinct from diagnostic X402_PRICE / ping. Product settle registration requires dual TA-221 flags; Base mainnet also requires X402_MAINNET_OPT_IN via resolveCdpConfig.",
    },
    upstream: {
      repo: "btc-insights-mcp-server",
      capability: "get_network_overview",
      provider: "public-chain",
      licenseCommercialRedistribution: "option-b-public-chain-slice",
    },
    entitlement: {
      owner: "terrahash-autopilot/packages/entitlement",
      cdpAdapter: "worker-evidence-mapper-ready",
      mgPaymentContext: "not used for CDP Path B",
    },
    failurePolicy: {
      unpaid: "402 Payment Required",
      invalidPayment: "402 / reject without delivery",
      originMissing: "503 without settlement registration",
      upstreamStaleOrUnavailable: "handler >=400 cancels settle; no charge",
      paidButUndelivered:
        "cancel settle when handler fails (middleware semantics)",
      settleUnknown: "Autopilot reconciliation; no automatic recharge",
      refund: "no automated refund; escalate to operator",
    },
    bazaarExtensions: paidProductBazaarExtensions(),
  };
}
