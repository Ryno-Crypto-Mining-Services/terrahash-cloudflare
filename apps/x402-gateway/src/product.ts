/**
 * Proposed first paid product slice — contract fixture only.
 *
 * Owner of useful data: btc-insights-mcp-server capability `get_network_overview`.
 * Canonical ledger: terrahash-autopilot `packages/entitlement` (MG PAYMENT-CONTEXT
 * today; CDP settle evidence adapter is PROPOSED / not implemented).
 *
 * This Worker must not invent an independent ledger or mint MG JWTs for CDP.
 */

import {
  PAID_PRODUCT_DESCRIPTION,
  PAID_PRODUCT_OUTPUT_EXAMPLE,
  paidProductBazaarExtensions,
} from "./discovery";
import {
  DEFAULT_PAID_PRICE,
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
    amount: typeof DEFAULT_PAID_PRICE;
    currency: "USD";
    asset: "USDC";
    network: typeof NETWORK_BASE_SEPOLIA;
    recipientBinding: "Worker pay-to binding aliases";
    approved: false;
    note: string;
  };
  upstream: {
    repo: "btc-insights-mcp-server";
    capability: "get_network_overview";
    provider: "hashrate-index";
    licenseCommercialRedistribution: "unknown";
  };
  entitlement: {
    owner: "terrahash-autopilot/packages/entitlement";
    cdpAdapter: "proposed";
    mgPaymentContext: "not used for CDP Path B";
  };
  failurePolicy: {
    unpaid: "402 Payment Required";
    invalidPayment: "402 / reject without delivery";
    originMissing: "503 without settlement registration";
    paidButUndelivered: "cancel settle when handler fails (middleware semantics)";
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
      amount: DEFAULT_PAID_PRICE,
      currency: "USD",
      asset: "USDC",
      network: NETWORK_BASE_SEPOLIA,
      recipientBinding: "Worker pay-to binding aliases",
      approved: false,
      note: "Diagnostic ping price is not approved product pricing; founder must set X402_PRICE before enablement.",
    },
    upstream: {
      repo: "btc-insights-mcp-server",
      capability: "get_network_overview",
      provider: "hashrate-index",
      licenseCommercialRedistribution: "unknown",
    },
    entitlement: {
      owner: "terrahash-autopilot/packages/entitlement",
      cdpAdapter: "proposed",
      mgPaymentContext: "not used for CDP Path B",
    },
    failurePolicy: {
      unpaid: "402 Payment Required",
      invalidPayment: "402 / reject without delivery",
      originMissing: "503 without settlement registration",
      paidButUndelivered:
        "cancel settle when handler fails (middleware semantics)",
      refund: "no automated refund; escalate to operator",
    },
    bazaarExtensions: paidProductBazaarExtensions(),
  };
}
