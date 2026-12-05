/**
 * TA-345: settle armed + same Keycloak/registry hostname → fail-closed 404
 * (no 402 leak). Distinct from mint-smoke (settle off) which may share hosts.
 */

import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

describe("x402 gateway Worker (settle armed, same-host IdP+registry)", () => {
  it("fail-closes paid MCP path when transport is not isolated", async () => {
    const response = await SELF.fetch(
      "https://worker.test/v1/paid/mcp/btc-insights",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Mcp-Method": "tools/call",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "network_market_brief", arguments: {} },
        }),
      },
    );
    expect(response.status).toBe(404);
  });
});
