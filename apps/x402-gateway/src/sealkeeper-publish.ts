/**
 * SealKeeper price publishing + wallet ownership proofs for the paid host.
 *
 * Serves `GET /.well-known/x402` and `GET /openapi.json` on the gateway
 * (e.g. x402.rynocrypto.com). Price / network / asset / payTo are derived
 * from the same env + price-table overlays that build live 402 challenges so
 * published prices cannot drift from `PAYMENT-REQUIRED` accepts.
 *
 * `X402_OWNERSHIP_PROOFS` is an optional non-secret var: comma-separated or
 * JSON array of EIP-191 `personal_sign` signatures (`0x` + 130 hex) over the
 * origin. Omitted when unset/empty/invalid so deploy works before the
 * signature is added.
 */

import { getDefaultAsset } from "@x402/evm";
import {
  MAINNET_PAID_MCP_SESSION_PRICE,
  NETWORK_BASE_MAINNET,
  PAID_PING_PATH,
  PAID_PRODUCT_PATH,
  isValidPayToAddress,
  paidMcpBtcInsightsEnabled,
  payToAddress,
  resolveCdpConfig,
  resolveConfiguredNetwork,
  settleMode,
  type Caip2Network,
  type WorkerEnv,
} from "./env";
import { PAID_ROUTE_ROWS } from "./paid-routes-data";
import {
  paidRoutePath,
  withPaidRouteEnvOverrides,
  type PaidRouteRow,
} from "./paid-routes";
import { usdMoneyToAtomicUsdc } from "./settle-evidence";

export const WELL_KNOWN_X402_PATH = "/.well-known/x402";
export const OPENAPI_JSON_PATH = "/openapi.json";

/** EIP-191 personal_sign proof: 0x + 65-byte signature as 130 hex digits. */
export const OWNERSHIP_PROOF_RE = /^0x[0-9a-fA-F]{130}$/;

const MAX_OWNERSHIP_PROOFS = 10;

export type SealkeeperHttpMethod = "GET" | "POST";

export type SealkeeperAccepts = {
  scheme: "exact";
  network: Caip2Network;
  asset: string;
  amount: string;
  maxAmountRequired: string;
  payTo: `0x${string}`;
};

export type SealkeeperResource = {
  url: string;
  method: SealkeeperHttpMethod;
  accepts: SealkeeperAccepts[];
};

export type SealkeeperWellKnownDocument = {
  resources: SealkeeperResource[];
  ownershipProofs?: string[];
};

export type SealkeeperOpenApiDocument = {
  openapi: "3.1.0";
  info: {
    title: string;
    version: string;
    description: string;
  };
  servers: Array<{ url: string }>;
  paths: Record<
    string,
    {
      get?: SealkeeperOpenApiOperation;
      post?: SealkeeperOpenApiOperation;
    }
  >;
};

type SealkeeperOpenApiOperation = {
  summary: string;
  "x-payment-info": {
    price: {
      mode: "fixed";
      amount: string;
      currency: "USD";
    };
  };
};

export type PublishedPaidEndpoint = {
  path: string;
  method: SealkeeperHttpMethod;
  price: string;
  network: Caip2Network;
  payTo: `0x${string}`;
  summary: string;
};

function trim(value: string | undefined): string {
  return value?.trim() ?? "";
}

/**
 * Parse optional `X402_OWNERSHIP_PROOFS`: JSON array or comma-separated list.
 * Invalid entries are dropped; result is capped at 10. Empty → undefined so
 * callers omit the field.
 */
export function parseOwnershipProofs(
  raw: string | undefined,
): string[] | undefined {
  const trimmed = trim(raw);
  if (trimmed.length === 0) {
    return undefined;
  }

  let candidates: string[] = [];
  if (trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (!Array.isArray(parsed)) {
        return undefined;
      }
      candidates = parsed.filter(
        (item): item is string => typeof item === "string",
      );
    } catch {
      return undefined;
    }
  } else {
    candidates = trimmed.split(",").map((part) => part.trim());
  }

  const proofs: string[] = [];
  for (const candidate of candidates) {
    if (!OWNERSHIP_PROOF_RE.test(candidate)) {
      continue;
    }
    proofs.push(candidate);
    if (proofs.length >= MAX_OWNERSHIP_PROOFS) {
      break;
    }
  }
  return proofs.length > 0 ? proofs : undefined;
}

/**
 * Strip the leading `$` from an x402 Money string for SealKeeper OpenAPI
 * `x-payment-info.price.amount` (e.g. `$0.005` → `0.005`).
 */
export function usdMoneyToOpenApiAmount(price: string): string | null {
  const match = /^\$(\d+)(?:\.(\d{1,6}))?$/.exec(price.trim());
  if (!match) {
    return null;
  }
  return match[2] !== undefined ? `${match[1]}.${match[2]}` : match[1];
}

/**
 * Default Exact USDC asset for a CAIP-2 network — same table `@x402/evm`
 * uses when building live payment requirements.
 */
export function usdcAssetForNetwork(network: Caip2Network): string | null {
  try {
    return getDefaultAsset(network).asset;
  } catch {
    return null;
  }
}

function overlayPaidRows(env: WorkerEnv): readonly PaidRouteRow[] {
  const enableBtcInsights = paidMcpBtcInsightsEnabled(env);
  const workerNetwork = resolveConfiguredNetwork(
    env,
  ).toLowerCase() as Caip2Network;
  return withPaidRouteEnvOverrides(PAID_ROUTE_ROWS, {
    enableBtcInsights,
    ...(enableBtcInsights
      ? {
          network: workerNetwork,
          ...(workerNetwork === NETWORK_BASE_MAINNET
            ? { sessionPrice: MAINNET_PAID_MCP_SESSION_PRICE }
            : {}),
        }
      : {}),
  });
}

/**
 * Paid endpoints that should appear in SealKeeper discovery / OpenAPI.
 * Uses the same overlay + CDP settle-registration rules as live 402 paths.
 */
export function resolvePublishedPaidEndpoints(
  env: WorkerEnv,
): PublishedPaidEndpoint[] {
  const payToRaw = payToAddress(env);
  if (!isValidPayToAddress(payToRaw)) {
    return [];
  }
  const payTo = payToRaw;
  const endpoints: PublishedPaidEndpoint[] = [];

  if (settleMode(env) === "cdp") {
    const resolved = resolveCdpConfig(env);
    if (resolved.ok) {
      endpoints.push({
        path: PAID_PING_PATH,
        method: "GET",
        price: resolved.config.price,
        network: resolved.config.network,
        payTo: resolved.config.payToAddress,
        summary: "Diagnostic Exact USDC ping",
      });
      // Same dual-flag gate as CDP settle registration (productEnabled +
      // productDeliveryReady); inlined to avoid importing the CDP Hono app.
      if (
        resolved.config.productEnabled &&
        resolved.config.productDeliveryReady
      ) {
        endpoints.push({
          path: PAID_PRODUCT_PATH,
          method: "GET",
          price: resolved.config.productPrice,
          network: resolved.config.network,
          payTo: resolved.config.payToAddress,
          summary: "Bitcoin network overview product",
        });
      }
    }
  }

  for (const row of overlayPaidRows(env)) {
    if (!row.enabled) {
      continue;
    }
    const path = paidRoutePath(row.kind, row.slug);
    const summary =
      row.kind === "mcp" && row.slug === "btc-insights"
        ? "Paid MCP BTC Insights (Exact USDC per tools/call)"
        : `Paid ${row.kind}/${row.slug}`;
    // SealKeeper probes GET and POST on the paid MCP URL; declare both so
    // either probe matches the same Exact price (live 402 is the same SKU).
    const methods: SealkeeperHttpMethod[] =
      row.kind === "mcp" && row.slug === "btc-insights"
        ? ["GET", "POST"]
        : ["POST"];
    for (const method of methods) {
      endpoints.push({
        path,
        method,
        price: row.price,
        network: row.network,
        payTo,
        summary,
      });
    }
  }

  return endpoints;
}

function buildAccepts(
  endpoint: PublishedPaidEndpoint,
): SealkeeperAccepts | null {
  const asset = usdcAssetForNetwork(endpoint.network);
  if (!asset) {
    return null;
  }
  let amount: string;
  try {
    amount = usdMoneyToAtomicUsdc(endpoint.price);
  } catch {
    return null;
  }
  return {
    scheme: "exact",
    network: endpoint.network,
    asset,
    amount,
    maxAmountRequired: amount,
    payTo: endpoint.payTo,
  };
}

/** Absolute origin for published URLs (no path, no trailing slash). */
export function originFromRequestUrl(requestUrl: string): string {
  const url = new URL(requestUrl);
  return url.origin;
}

export function buildWellKnownX402Document(
  env: WorkerEnv,
  origin: string,
): SealkeeperWellKnownDocument {
  const resources: SealkeeperResource[] = [];
  for (const endpoint of resolvePublishedPaidEndpoints(env)) {
    const accepts = buildAccepts(endpoint);
    if (!accepts) {
      continue;
    }
    resources.push({
      url: `${origin}${endpoint.path}`,
      method: endpoint.method,
      accepts: [accepts],
    });
  }

  const document: SealkeeperWellKnownDocument = { resources };
  const proofs = parseOwnershipProofs(env.X402_OWNERSHIP_PROOFS);
  if (proofs) {
    document.ownershipProofs = proofs;
  }
  return document;
}

export function buildOpenApiDocument(
  env: WorkerEnv,
  origin: string,
): SealkeeperOpenApiDocument {
  const paths: SealkeeperOpenApiDocument["paths"] = {};
  for (const endpoint of resolvePublishedPaidEndpoints(env)) {
    const amount = usdMoneyToOpenApiAmount(endpoint.price);
    if (!amount) {
      continue;
    }
    const operation: SealkeeperOpenApiOperation = {
      summary: endpoint.summary,
      "x-payment-info": {
        price: {
          mode: "fixed",
          amount,
          currency: "USD",
        },
      },
    };
    const existing = paths[endpoint.path] ?? {};
    if (endpoint.method === "GET") {
      paths[endpoint.path] = { ...existing, get: operation };
    } else {
      paths[endpoint.path] = { ...existing, post: operation };
    }
  }

  return {
    openapi: "3.1.0",
    info: {
      title: "TerraHash x402 gateway",
      version: "1.0.0",
      description:
        "OpenAPI for SealKeeper price publishing on the paid x402 host. Settlement remains Exact USDC via CDP Path B.",
    },
    servers: [{ url: origin }],
    paths,
  };
}

export function isSealkeeperPublishPath(pathname: string): boolean {
  return pathname === WELL_KNOWN_X402_PATH || pathname === OPENAPI_JSON_PATH;
}
