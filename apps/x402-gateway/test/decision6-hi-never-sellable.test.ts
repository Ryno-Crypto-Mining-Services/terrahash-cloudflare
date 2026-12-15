/**
 * Decision 6: Hashrate Index tools must never be priced or allowed on a
 * paid x402 route. Twin of the registry paid allowlist pin.
 */
import { describe, expect, it } from "vitest";
import paidRoutesJson from "../config/paid-routes.json";
import { BTC_INSIGHTS_TOOLS } from "../src/btc-insights-tools";
import {
  DECISION_6_PAID_ALLOWED_TOOLS,
  HI_NEVER_SELLABLE_TOOLS,
  decision6PaidAllowlistError,
  isHiNeverSellableTool,
} from "../src/decision6-paid-tools";
import { PAID_MCP_BTC_INSIGHTS_EXAMPLE_TOOL } from "../src/discovery";
import { validatePaidRoutes, type PaidRouteRow } from "../src/paid-routes";

describe("Decision 6: HI tools never sellable on x402", () => {
  it("keeps btc-insights paid route disabled with the exact non-HI allowlist", () => {
    const table = validatePaidRoutes(paidRoutesJson);
    expect(table.ok).toBe(true);
    if (!table.ok) {
      throw new Error(table.errors.join("; "));
    }
    const row = table.rows.find(
      (candidate) =>
        candidate.kind === "mcp" && candidate.slug === "btc-insights",
    );
    expect(row).toBeTruthy();
    expect(row?.enabled).toBe(false);
    expect([...(row?.allowedTools ?? [])]).toEqual([
      ...DECISION_6_PAID_ALLOWED_TOOLS,
    ]);
  });

  it("prices only Decision 6 tools and never an HI tool", () => {
    const priced = BTC_INSIGHTS_TOOLS.map((tool) => tool.name);
    expect(priced).toEqual([...DECISION_6_PAID_ALLOWED_TOOLS]);
    expect(priced).toHaveLength(8);
    for (const name of priced) {
      expect(isHiNeverSellableTool(name)).toBe(false);
    }
    for (const hi of HI_NEVER_SELLABLE_TOOLS) {
      expect(priced).not.toContain(hi);
    }
  });

  it("does not allow any HI tool on the committed paid route allowlist", () => {
    const table = validatePaidRoutes(paidRoutesJson);
    expect(table.ok).toBe(true);
    if (!table.ok) {
      throw new Error(table.errors.join("; "));
    }
    for (const row of table.rows) {
      if (row.kind !== "mcp" || !row.allowedTools) {
        continue;
      }
      for (const tool of row.allowedTools) {
        expect(
          isHiNeverSellableTool(tool),
          `${row.slug} must not allow HI tool ${tool}`,
        ).toBe(false);
      }
    }
  });

  it("uses a Decision 6 fallback example tool, never an HI tool", () => {
    expect(DECISION_6_PAID_ALLOWED_TOOLS).toContain(
      PAID_MCP_BTC_INSIGHTS_EXAMPLE_TOOL,
    );
    expect(isHiNeverSellableTool(PAID_MCP_BTC_INSIGHTS_EXAMPLE_TOOL)).toBe(
      false,
    );
  });

  it("fails closed in validatePaidRoutes when HI or non-Decision-6 tools are listed", () => {
    const table = validatePaidRoutes(paidRoutesJson);
    expect(table.ok).toBe(true);
    if (!table.ok) {
      throw new Error(table.errors.join("; "));
    }
    const base = table.rows.find(
      (candidate) =>
        candidate.kind === "mcp" && candidate.slug === "btc-insights",
    );
    expect(base).toBeTruthy();
    const asJson = (allowedTools: string[]) => [
      {
        ...(base as PaidRouteRow),
        allowedTools,
      },
      ...table.rows.filter((row) => row.slug !== "btc-insights"),
    ];

    const withHi = validatePaidRoutes(
      asJson([...DECISION_6_PAID_ALLOWED_TOOLS, "get_network_hashrate"]),
    );
    expect(withHi.ok).toBe(false);
    if (!withHi.ok) {
      expect(withHi.errors.join(" ")).toMatch(/Hashrate Index tool/);
    }

    const withExtra = validatePaidRoutes(
      asJson([...DECISION_6_PAID_ALLOWED_TOOLS, "get_coingecko_btc_price"]),
    );
    expect(withExtra.ok).toBe(false);
    if (!withExtra.ok) {
      expect(withExtra.errors.join(" ")).toMatch(/Decision 6 paid allowlist/);
    }

    expect(decision6PaidAllowlistError(["get_pool_hashrate"])).toMatch(
      /Decision 6 paid allowlist/,
    );
    expect(
      decision6PaidAllowlistError([...DECISION_6_PAID_ALLOWED_TOOLS]),
    ).toBeNull();
  });
});
