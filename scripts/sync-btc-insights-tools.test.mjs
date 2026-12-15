import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildSnapshot } from "./sync-btc-insights-tools.mjs";

const routes = [
  {
    kind: "mcp",
    slug: "btc-insights",
    allowedTools: ["get_network_overview"],
  },
];

function tool(overrides = {}) {
  return {
    name: "get_network_overview",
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

describe("buildSnapshot read-only gate", () => {
  it("accepts an explicit read-only tool", () => {
    const snapshot = buildSnapshot({ tools: [tool()] }, routes);
    assert.equal(snapshot.length, 1);
    assert.equal(snapshot[0].name, "get_network_overview");
  });

  it("accepts a generated catalog that declares read-only once", () => {
    const generated = { ...tool() };
    delete generated.readOnly;
    delete generated.example;
    generated.exampleArguments = {};
    const snapshot = buildSnapshot(
      { filter: "read-only", tools: [generated] },
      routes,
    );
    assert.equal(snapshot.length, 1);
    assert.deepEqual(snapshot[0].example, {});
  });

  it("rejects a missing or non-boolean readOnly flag", () => {
    const missing = { ...tool() };
    delete missing.readOnly;
    assert.throws(
      () => buildSnapshot({ tools: [missing] }, routes),
      /must set readOnly true/,
    );
    assert.throws(
      () => buildSnapshot({ tools: [tool({ readOnly: "yes" })] }, routes),
      /must set readOnly true/,
    );
  });

  it("rejects excluded names separately from the read-only check", () => {
    assert.throws(
      () =>
        buildSnapshot(
          {
            tools: [
              tool({
                name: "get_asset_status",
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
              tool({
                name: "get_network_hashrate",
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
});
