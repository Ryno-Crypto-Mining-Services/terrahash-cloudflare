import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildSnapshot } from "./sync-btc-insights-tools.mjs";

const DECISION_6 = [
  "get_braiins_spot_orderbook",
  "get_braiins_spot_trades",
  "get_braiins_spot_bars",
  "get_braiins_spot_stats",
  "get_braiins_spot_settings",
  "get_derivatives_orderbook",
  "get_pool_hashrate",
  "get_network_overview",
];

const routes = [
  {
    kind: "mcp",
    slug: "btc-insights",
    allowedTools: [...DECISION_6],
  },
];

function tool(name, overrides = {}) {
  return {
    name,
    description:
      "Returns the network overview for miners deciding whether to keep hashing.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    example: {},
    readOnly: true,
    ...overrides,
  };
}

function decision6Artifact(overrides = {}) {
  return {
    tools: DECISION_6.map((name) => tool(name, overrides[name])),
  };
}

describe("buildSnapshot read-only gate", () => {
  it("accepts an explicit read-only Decision 6 allowlist", () => {
    const snapshot = buildSnapshot(decision6Artifact(), routes);
    assert.equal(snapshot.length, 8);
    assert.deepEqual(
      snapshot.map((entry) => entry.name),
      DECISION_6,
    );
  });

  it("accepts a generated catalog that declares read-only once", () => {
    const tools = DECISION_6.map((name) => {
      const generated = { ...tool(name) };
      delete generated.readOnly;
      delete generated.example;
      generated.exampleArguments = {};
      return generated;
    });
    const snapshot = buildSnapshot({ filter: "read-only", tools }, routes);
    assert.equal(snapshot.length, 8);
    assert.deepEqual(snapshot[0].example, {});
  });

  it("rejects a missing or non-boolean readOnly flag", () => {
    const missing = { ...tool("get_network_overview") };
    delete missing.readOnly;
    assert.throws(
      () =>
        buildSnapshot(
          {
            tools: DECISION_6.map((name) =>
              name === "get_network_overview" ? missing : tool(name),
            ),
          },
          routes,
        ),
      /must set readOnly true/,
    );
    assert.throws(
      () =>
        buildSnapshot(
          {
            tools: DECISION_6.map((name) =>
              name === "get_network_overview"
                ? tool(name, { readOnly: "yes" })
                : tool(name),
            ),
          },
          routes,
        ),
      /must set readOnly true/,
    );
  });

  it("rejects excluded names separately from the read-only check", () => {
    assert.throws(
      () =>
        buildSnapshot(
          {
            tools: [
              tool("get_asset_status", {
                readOnly: true,
              }),
            ],
          },
          [
            {
              kind: "mcp",
              slug: "btc-insights",
              allowedTools: ["get_asset_status"],
            },
          ],
        ),
      /excluded tool get_asset_status/,
    );
  });

  it("rejects Hashrate Index tools on the paid allowlist (Decision 6)", () => {
    assert.throws(
      () =>
        buildSnapshot(
          {
            tools: [
              tool("get_network_hashrate", {
                readOnly: true,
              }),
            ],
          },
          [
            {
              kind: "mcp",
              slug: "btc-insights",
              allowedTools: ["get_network_hashrate"],
            },
          ],
        ),
      /Hashrate Index tool get_network_hashrate/,
    );
  });

  it("rejects non-HI extras outside the exact Decision 6 set", () => {
    assert.throws(
      () =>
        buildSnapshot(
          {
            tools: [
              ...DECISION_6.map((name) => tool(name)),
              tool("get_coingecko_btc_price"),
            ],
          },
          [
            {
              kind: "mcp",
              slug: "btc-insights",
              allowedTools: [...DECISION_6, "get_coingecko_btc_price"],
            },
          ],
        ),
      /must equal Decision 6 paid allowlist/,
    );
  });

  it("strips HI tool-name cross-references from sellable descriptions", () => {
    const snapshot = buildSnapshot(
      decision6Artifact({
        get_pool_hashrate: {
          description:
            "Pool telemetry only.\nFor network hashrate, use get_network_hashrate.\n",
        },
      }),
      routes,
    );
    const pool = snapshot.find((entry) => entry.name === "get_pool_hashrate");
    assert.ok(pool);
    assert.equal(pool.description.includes("get_network_hashrate"), false);
    assert.match(pool.description, /Pool telemetry only/);
  });
});
