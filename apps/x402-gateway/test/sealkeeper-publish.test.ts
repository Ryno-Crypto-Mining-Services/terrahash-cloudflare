/**
 * Unit tests for SealKeeper discovery / OpenAPI builders and ownership proofs.
 * Synthetic signatures are constructed in code (no fake secret-looking blobs).
 */

import { describe, expect, it } from "vitest";
import { MAINNET_PAID_MCP_SESSION_PRICE, type WorkerEnv } from "../src/env";
import {
  OWNERSHIP_PROOF_RE,
  buildOpenApiDocument,
  buildWellKnownX402Document,
  parseOwnershipProofs,
  resolvePublishedPaidEndpoints,
  usdMoneyToOpenApiAmount,
  usdcAssetForNetwork,
} from "../src/sealkeeper-publish";
import { usdMoneyToAtomicUsdc } from "../src/settle-evidence";

/** Build a syntactically valid EIP-191-shaped proof (not a real signature). */
function syntheticOwnershipProof(seedByte: number): string {
  const hex = seedByte.toString(16).padStart(2, "0").repeat(65);
  const proof = `0x${hex}`;
  expect(OWNERSHIP_PROOF_RE.test(proof)).toBe(true);
  return proof;
}

const MAINNET_PAY_TO = "0x00000000000000000000000000000000000000aA" as const;

function mainnetArmedEnv(extra: WorkerEnv = {}): WorkerEnv {
  return {
    X402_SETTLE_MODE: "cdp",
    X402_NETWORK: "eip155:8453",
    X402_PRICE: "$0.001",
    X402_PRODUCT_PRICE: "$0.01",
    X402_MAINNET_OPT_IN: "true",
    X402_PRODUCT_ENABLED: "false",
    X402_PRODUCT_DELIVERY_READY: "false",
    X402_PAID_MCP_BTC_INSIGHTS_ENABLED: "true",
    X402_PAID_MCP_SESSION_SETTLE_ENABLED: "true",
    CDP_API_KEY: "organizations/test/apiKeys/test-key-id",
    CDP_API_SECRET:
      "z3s4WbEXpCRXRDuPhKCAiFUM0WuH7yo8e2f6dLg7glbWWIeJQfMAjjeCYRear2OXeaP7QPivg2De/9g6tm1axw==",
    PAY_TO_ADDRESS: MAINNET_PAY_TO,
    ...extra,
  };
}

describe("parseOwnershipProofs", () => {
  it("returns undefined when unset or empty", () => {
    expect(parseOwnershipProofs(undefined)).toBeUndefined();
    expect(parseOwnershipProofs("")).toBeUndefined();
    expect(parseOwnershipProofs("   ")).toBeUndefined();
  });

  it("parses comma-separated valid proofs and drops invalid entries", () => {
    const a = syntheticOwnershipProof(0xab);
    const b = syntheticOwnershipProof(0xcd);
    const parsed = parseOwnershipProofs(
      `${a}, not-a-proof, ${b}, 0xshort, ${a.slice(0, 10)}`,
    );
    expect(parsed).toEqual([a, b]);
  });

  it("parses a JSON array of proofs", () => {
    const a = syntheticOwnershipProof(0x11);
    const b = syntheticOwnershipProof(0x22);
    expect(parseOwnershipProofs(JSON.stringify([a, b, "0xdead"]))).toEqual([
      a,
      b,
    ]);
  });

  it("returns undefined for invalid JSON arrays or all-invalid input", () => {
    expect(parseOwnershipProofs("{not-json")).toBeUndefined();
    expect(
      parseOwnershipProofs(JSON.stringify({ proofs: [] })),
    ).toBeUndefined();
    expect(parseOwnershipProofs("0xabc,totally-invalid")).toBeUndefined();
  });

  it("caps at 10 proofs", () => {
    const many = Array.from({ length: 12 }, (_, i) =>
      syntheticOwnershipProof((i + 1) % 255 || 1),
    );
    const parsed = parseOwnershipProofs(many.join(","));
    expect(parsed).toHaveLength(10);
    expect(parsed).toEqual(many.slice(0, 10));
  });
});

describe("usdMoneyToOpenApiAmount", () => {
  it("strips $ for SealKeeper fixed price amounts", () => {
    expect(usdMoneyToOpenApiAmount("$0.005")).toBe("0.005");
    expect(usdMoneyToOpenApiAmount("$0.01")).toBe("0.01");
    expect(usdMoneyToOpenApiAmount("$1")).toBe("1");
    expect(usdMoneyToOpenApiAmount("nope")).toBeNull();
  });
});

describe("buildWellKnownX402Document / buildOpenApiDocument", () => {
  const origin = "https://x402.rynocrypto.com";

  it("omits ownershipProofs when unset and publishes MCP + ping", () => {
    const env = mainnetArmedEnv();
    const doc = buildWellKnownX402Document(env, origin);
    expect(doc).not.toHaveProperty("ownershipProofs");

    const mcpResources = doc.resources.filter(
      (r) => r.url === `${origin}/v1/paid/mcp/btc-insights`,
    );
    expect(mcpResources.map((r) => r.method).sort()).toEqual(["GET", "POST"]);
    for (const mcp of mcpResources) {
      const accepts = mcp.accepts[0];
      expect(accepts?.scheme).toBe("exact");
      expect(accepts?.network).toBe("eip155:8453");
      expect(accepts?.amount).toBe("5000");
      expect(accepts?.maxAmountRequired).toBe("5000");
      expect(accepts?.payTo).toBe(MAINNET_PAY_TO);
      expect(String(accepts?.asset).toLowerCase()).toBe(
        usdcAssetForNetwork("eip155:8453")!.toLowerCase(),
      );
      expect(accepts?.amount).toBe(
        usdMoneyToAtomicUsdc(MAINNET_PAID_MCP_SESSION_PRICE),
      );
    }

    const ping = doc.resources.find((r) => r.url === `${origin}/v1/paid/ping`);
    expect(ping?.method).toBe("GET");
    expect(ping?.accepts[0]?.amount).toBe("1000");
  });

  it("includes ownershipProofs when configured", () => {
    const proof = syntheticOwnershipProof(0x42);
    const doc = buildWellKnownX402Document(
      mainnetArmedEnv({ X402_OWNERSHIP_PROOFS: proof }),
      origin,
    );
    expect(doc.ownershipProofs).toEqual([proof]);
  });

  it("omits ownershipProofs when all configured signatures are invalid", () => {
    const doc = buildWellKnownX402Document(
      mainnetArmedEnv({ X402_OWNERSHIP_PROOFS: "0xabc,bad" }),
      origin,
    );
    expect(doc).not.toHaveProperty("ownershipProofs");
  });

  it("returns empty resources without a valid payTo", () => {
    const env = mainnetArmedEnv({ PAY_TO_ADDRESS: "", X402_PAY_TO: "" });
    expect(resolvePublishedPaidEndpoints(env)).toEqual([]);
    expect(buildWellKnownX402Document(env, origin).resources).toEqual([]);
  });

  it("builds OpenAPI 3.1.0 with x-payment-info.price fixed USD", () => {
    const doc = buildOpenApiDocument(mainnetArmedEnv(), origin);
    expect(doc.openapi).toBe("3.1.0");
    expect(doc.servers).toEqual([{ url: origin }]);
    const mcpPath = doc.paths["/v1/paid/mcp/btc-insights"];
    const expectedPrice = {
      price: { mode: "fixed", amount: "0.005", currency: "USD" },
    };
    expect(mcpPath?.get?.["x-payment-info"]).toEqual(expectedPrice);
    expect(mcpPath?.post?.["x-payment-info"]).toEqual(expectedPrice);
    const ping = doc.paths["/v1/paid/ping"]?.get;
    expect(ping?.["x-payment-info"]).toEqual({
      price: { mode: "fixed", amount: "0.001", currency: "USD" },
    });
  });
});
