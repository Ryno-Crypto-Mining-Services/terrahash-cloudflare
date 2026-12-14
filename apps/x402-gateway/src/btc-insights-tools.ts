/**
 * Synced btc-insights tool catalog. tools/list and Bazaar both read this
 * file. Regenerate with scripts/sync-btc-insights-tools.mjs from the vendored
 * upstream artifact. Do not hand-edit schemas or examples.
 */

import btcInsightsToolsJson from "../config/btc-insights-tools.json";

export type BtcInsightsTool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  example: Record<string, unknown>;
};

export const BTC_INSIGHTS_TOOLS: readonly BtcInsightsTool[] =
  btcInsightsToolsJson as BtcInsightsTool[];

const toolsByName = new Map(
  BTC_INSIGHTS_TOOLS.map((tool) => [tool.name, tool] as const),
);

export function btcInsightsToolByName(
  name: string,
): BtcInsightsTool | undefined {
  return toolsByName.get(name);
}

/** Wire tools/list object. Examples stay gateway-side for Bazaar. */
export type PublishedMcpTool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
};

export function publishedMcpTool(tool: BtcInsightsTool): PublishedMcpTool {
  const published: PublishedMcpTool = {
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
  };
  if (tool.outputSchema) {
    published.outputSchema = tool.outputSchema;
  }
  return published;
}
