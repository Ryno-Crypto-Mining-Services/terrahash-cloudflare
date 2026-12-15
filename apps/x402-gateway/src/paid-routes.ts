/**
 * Price table for per-session MCP/agent sale (ADR-x402-registry-gateway-mvp).
 *
 * One slug = one price. Missing/invalid fields reject the row at validation.
 * Rows default to enabled=false; production stay fail-closed until explicit opt-in.
 */

import { decision6PaidAllowlistError } from "./decision6-paid-tools";
import { isAllowedNetwork, isAllowedPrice, type Caip2Network } from "./env";

export type PaidRouteKind = "mcp" | "agent";

export type PaidRouteRow = {
  slug: string;
  kind: PaidRouteKind;
  price: string;
  network: Caip2Network;
  enabled: boolean;
  gatewayPath: string;
  sessionWindowSeconds: number;
  sessionCallCap: number;
  sessionRateLimit: number;
  requiredScope: string;
  /**
   * MCP `tools/call` allowlist (`params.name`). Required for `kind=mcp`
   * (validated at table load). Empty list fails closed at request time.
   * Optional for `kind=agent`.
   */
  allowedTools?: readonly string[];
};

export type PaidRouteValidation =
  { ok: true; rows: PaidRouteRow[] } | { ok: false; errors: string[] };

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SCOPE_RE = /^mcp-servers-restricted\/[a-z0-9][a-z0-9\-/_]*$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function requireString(
  row: Record<string, unknown>,
  field: string,
  errors: string[],
  index: number,
): string | null {
  const value = row[field];
  if (typeof value !== "string" || value.trim().length === 0) {
    errors.push(`row[${index}].${field} must be a non-empty string`);
    return null;
  }
  return value.trim();
}

function requirePositiveInt(
  row: Record<string, unknown>,
  field: string,
  errors: string[],
  index: number,
): number | null {
  const value = row[field];
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    !Number.isFinite(value) ||
    value <= 0
  ) {
    errors.push(`row[${index}].${field} must be a positive integer`);
    return null;
  }
  return value;
}

/**
 * Validate a raw JSON price-table document.
 * Invalid rows are rejected (not silently dropped).
 */
export function validatePaidRoutes(raw: unknown): PaidRouteValidation {
  if (!Array.isArray(raw)) {
    return { ok: false, errors: ["paid-routes root must be an array"] };
  }

  const errors: string[] = [];
  const rows: PaidRouteRow[] = [];
  const seen = new Set<string>();

  raw.forEach((entry, index) => {
    if (!isRecord(entry)) {
      errors.push(`row[${index}] must be an object`);
      return;
    }

    const slug = requireString(entry, "slug", errors, index);
    const kindRaw = requireString(entry, "kind", errors, index);
    const price = requireString(entry, "price", errors, index);
    const networkRaw = requireString(entry, "network", errors, index);
    const gatewayPath = requireString(entry, "gatewayPath", errors, index);
    const requiredScope = requireString(entry, "requiredScope", errors, index);
    const sessionWindowSeconds = requirePositiveInt(
      entry,
      "sessionWindowSeconds",
      errors,
      index,
    );
    const sessionCallCap = requirePositiveInt(
      entry,
      "sessionCallCap",
      errors,
      index,
    );
    const sessionRateLimit = requirePositiveInt(
      entry,
      "sessionRateLimit",
      errors,
      index,
    );

    let enabled = false;
    if (entry.enabled === undefined) {
      enabled = false;
    } else if (typeof entry.enabled === "boolean") {
      enabled = entry.enabled;
    } else {
      errors.push(`row[${index}].enabled must be a boolean when present`);
      return;
    }

    if (
      !slug ||
      !kindRaw ||
      !price ||
      !networkRaw ||
      !gatewayPath ||
      !requiredScope
    ) {
      return;
    }
    if (
      sessionWindowSeconds === null ||
      sessionCallCap === null ||
      sessionRateLimit === null
    ) {
      return;
    }

    if (!SLUG_RE.test(slug)) {
      errors.push(`row[${index}].slug must be kebab-case alphanumeric`);
      return;
    }
    if (kindRaw !== "mcp" && kindRaw !== "agent") {
      errors.push(`row[${index}].kind must be mcp|agent`);
      return;
    }
    if (!isAllowedPrice(price)) {
      errors.push(`row[${index}].price is out of allowed USD bounds`);
      return;
    }
    if (!isAllowedNetwork(networkRaw)) {
      errors.push(`row[${index}].network must be eip155:8453 or eip155:84532`);
      return;
    }
    if (!gatewayPath.startsWith("/")) {
      errors.push(`row[${index}].gatewayPath must start with /`);
      return;
    }
    if (
      !SCOPE_RE.test(requiredScope) ||
      requiredScope.includes("unrestricted")
    ) {
      errors.push(
        `row[${index}].requiredScope must be path-scoped mcp-servers-restricted/*`,
      );
      return;
    }

    const key = `${kindRaw}:${slug}`;
    if (seen.has(key)) {
      errors.push(`duplicate row for ${key}`);
      return;
    }
    seen.add(key);

    let allowedTools: string[] | undefined;
    if (entry.allowedTools === undefined) {
      if (kindRaw === "mcp") {
        errors.push(`row[${index}].allowedTools is required for kind=mcp`);
        return;
      }
    } else {
      if (!Array.isArray(entry.allowedTools)) {
        errors.push(`row[${index}].allowedTools must be an array of strings`);
        return;
      }
      const tools: string[] = [];
      for (let i = 0; i < entry.allowedTools.length; i += 1) {
        const tool = entry.allowedTools[i];
        if (typeof tool !== "string" || tool.trim().length === 0) {
          errors.push(
            `row[${index}].allowedTools[${i}] must be a non-empty string`,
          );
          return;
        }
        tools.push(tool.trim());
      }
      allowedTools = tools;
    }

    if (kindRaw === "mcp" && slug === "btc-insights") {
      const decision6Error = decision6PaidAllowlistError(allowedTools);
      if (decision6Error) {
        errors.push(`row[${index}].${decision6Error}`);
        return;
      }
    }

    rows.push({
      slug,
      kind: kindRaw,
      price,
      network: networkRaw,
      enabled,
      gatewayPath,
      sessionWindowSeconds,
      sessionCallCap,
      sessionRateLimit,
      requiredScope,
      ...(allowedTools ? { allowedTools } : {}),
    });
  });

  if (errors.length > 0) {
    return { ok: false, errors };
  }
  return { ok: true, rows };
}

export function findPaidRoute(
  rows: readonly PaidRouteRow[],
  kind: string,
  slug: string,
): PaidRouteRow | null {
  const normalizedKind = kind.trim().toLowerCase();
  const normalizedSlug = slug.trim().toLowerCase();
  return (
    rows.find(
      (row) => row.kind === normalizedKind && row.slug === normalizedSlug,
    ) ?? null
  );
}

export type PaidRouteEnvOverrides = {
  /** When true, force `mcp:btc-insights` enabled regardless of table row. */
  enableBtcInsights?: boolean;
  /**
   * Align the btc-insights row network to the Worker `X402_NETWORK` so
   * challenge/session Exact matches Path B (needed for mainnet unpaid 402).
   */
  network?: Caip2Network;
  /**
   * Optional Exact USD for the overlaid btc-insights session row. On Base
   * mainnet, pin `$0.01` (10000 atomic); keep ping Exact-distinct (`$0.001`).
   */
  sessionPrice?: string;
};

/**
 * Apply environment opt-ins onto the checked-in price table.
 * Table rows stay `enabled=false` by default; staging/production can open
 * specific slugs via flags without baking production-open into the JSON.
 * When enabling, optional `network` / `sessionPrice` remap the row so mainnet
 * unpaid 402 + Exact non-collision work without flipping `X402_NETWORK`.
 */
export function withPaidRouteEnvOverrides(
  rows: readonly PaidRouteRow[],
  overrides: PaidRouteEnvOverrides,
): readonly PaidRouteRow[] {
  if (!overrides.enableBtcInsights) {
    return rows;
  }
  let changed = false;
  const next = rows.map((row) => {
    if (row.kind !== "mcp" || row.slug !== "btc-insights") {
      return row;
    }
    const network = overrides.network ?? row.network;
    const price = overrides.sessionPrice ?? row.price;
    if (row.enabled && network === row.network && price === row.price) {
      return row;
    }
    changed = true;
    return {
      ...row,
      enabled: true,
      network,
      price,
    };
  });
  return changed ? next : rows;
}

export function paidRoutePath(kind: PaidRouteKind, slug: string): string {
  return `/v1/paid/${kind}/${slug}`;
}
