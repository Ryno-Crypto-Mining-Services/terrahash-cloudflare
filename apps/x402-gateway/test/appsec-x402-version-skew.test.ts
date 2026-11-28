/**
 * AppSec #65–#68: single @x402/core instance + mocked facilitator settle gates.
 * Hold merge until Elvis OK; no live/testnet facilitator calls.
 */

import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type {
  SettleResultContext,
  x402ResourceServer,
} from "@x402/core/server";
import {
  EntitlementClient,
  type EntitlementTransport,
} from "../src/entitlement-client";
import {
  attachProductEntitlementReporter,
  PRODUCT_RESOURCE_ID,
} from "../src/entitlement-report";
import {
  DEFAULT_PRODUCT_PRICE,
  NETWORK_BASE_SEPOLIA,
  PAID_PRODUCT_PATH,
} from "../src/env";
import gatewayPackage from "../package.json";
import { buildProductCancelSettleHarness } from "./product-cancel-settle-harness";

const PINNED_X402_VERSION = "2.32.0";
const X402_PACKAGES = [
  "@x402/core",
  "@x402/evm",
  "@x402/extensions",
  "@x402/hono",
] as const;

const harnessConfig = {
  apiKeyId: "organizations/test/apiKeys/test-key-id",
  apiKeySecret:
    "z3s4WbEXpCRXRDuPhKCAiFUM0WuH7yo8e2f6dLg7glbWWIeJQfMAjjeCYRear2OXeaP7QPivg2De/9g6tm1axw==",
  facilitatorEndpoint: "https://api.cdp.coinbase.com/platform/v2/x402",
  payToAddress: "0x00000000000000000000000000000000000000aA" as `0x${string}`,
  network: NETWORK_BASE_SEPOLIA,
  price: "$0.01",
  productPrice: DEFAULT_PRODUCT_PRICE,
  productEnabled: false,
  productDeliveryReady: false,
};

const CDP_SUPPORTED = {
  kinds: [
    {
      x402Version: 2,
      scheme: "exact",
      network: "eip155:84532",
    },
  ],
  extensions: [] as string[],
  signers: {} as Record<string, string[]>,
};

function encodePaymentSignature(payload: unknown): string {
  return btoa(JSON.stringify(payload));
}

function decodePaymentRequired(header: string | null): Record<string, unknown> {
  expect(header).toBeTruthy();
  return JSON.parse(atob(header as string)) as Record<string, unknown>;
}

function readPackageJson(packageJsonPath: string): {
  name?: string;
  version: string;
} {
  return JSON.parse(readFileSync(packageJsonPath, "utf8")) as {
    name?: string;
    version: string;
  };
}

/** Resolve a package root by walking up from an exported entry (exports hide package.json). */
function resolvePackageRoot(
  packageName: string,
  entrySpecifier: string,
  fromPaths: string[],
): string {
  const require = createRequire(import.meta.url);
  let dir = dirname(
    require.resolve(entrySpecifier, { paths: fromPaths }),
  );
  for (;;) {
    const pkgPath = join(dir, "package.json");
    try {
      const pkg = readPackageJson(pkgPath);
      if (pkg.name === packageName) {
        return dir;
      }
    } catch {
      // keep walking
    }
    const parent = dirname(dir);
    if (parent === dir) {
      throw new Error(`package root not found for ${packageName}`);
    }
    dir = parent;
  }
}

const PACKAGE_ENTRY: Record<(typeof X402_PACKAGES)[number], string> = {
  "@x402/core": "@x402/core/server",
  "@x402/evm": "@x402/evm/exact/server",
  "@x402/extensions": "@x402/extensions/bazaar",
  "@x402/hono": "@x402/hono",
};

describe("AppSec @x402 version skew (#65–#68)", () => {
  it("pins all @x402/* gateway deps to the same exact version", () => {
    for (const name of X402_PACKAGES) {
      expect(gatewayPackage.dependencies[name]).toBe(PINNED_X402_VERSION);
    }
  });

  it("resolves a single @x402/core instance across core/evm/extensions/hono", () => {
    const gatewayDir = dirname(fileURLToPath(import.meta.url));
    const packageRoots = X402_PACKAGES.map((name) =>
      resolvePackageRoot(name, PACKAGE_ENTRY[name], [gatewayDir]),
    );

    const require = createRequire(import.meta.url);
    const coreRoots = packageRoots.map((root) =>
      resolvePackageRoot("@x402/core", "@x402/core/server", [root]),
    );
    const uniqueRoots = [...new Set(coreRoots)];
    expect(uniqueRoots).toHaveLength(1);

    const versions = uniqueRoots.map((root) =>
      readPackageJson(join(root, "package.json")).version,
    );
    expect(versions).toEqual([PINNED_X402_VERSION]);

    // Nested copies under any package root must not diverge.
    for (const root of packageRoots) {
      const nested = join(root, "node_modules", "@x402", "core", "package.json");
      try {
        expect(readPackageJson(nested).version).toBe(PINNED_X402_VERSION);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          throw error;
        }
      }
    }

    // Sanity: root install matches pin.
    const rootCore = resolvePackageRoot(
      "@x402/core",
      "@x402/core/server",
      [gatewayDir],
    );
    expect(require.resolve("@x402/core/server", { paths: [rootCore] })).toBe(
      require.resolve("@x402/core/server", { paths: [gatewayDir] }),
    );
  });

  it("mocked facilitator: no payment header → 402 and zero settle", async () => {
    const originalFetch = globalThis.fetch;
    let settleCalls = 0;
    globalThis.fetch = (async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.includes("/platform/v2/x402/supported")) {
        return Response.json(CDP_SUPPORTED);
      }
      if (url.includes("/platform/v2/x402/settle")) {
        settleCalls += 1;
        return Response.json({ success: true, transaction: "0xdead" });
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    try {
      const { app, resourceServer } = buildProductCancelSettleHarness({
        config: harnessConfig,
        deliveryStub: { mode: "unavailable" },
      });
      await resourceServer.initialize();
      const challenge = await app.request(
        `https://worker.test${PAID_PRODUCT_PATH}`,
      );
      expect(challenge.status).toBe(402);
      expect(settleCalls).toBe(0);
      const body = (await challenge.json()) as Record<string, unknown>;
      expect(body).not.toHaveProperty("resource");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("mocked facilitator: invalid payment → 402, no content, zero settle", async () => {
    const originalFetch = globalThis.fetch;
    let settleCalls = 0;
    let verifyCalls = 0;
    globalThis.fetch = (async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.includes("/platform/v2/x402/supported")) {
        return Response.json(CDP_SUPPORTED);
      }
      if (url.includes("/platform/v2/x402/verify")) {
        verifyCalls += 1;
        return Response.json({
          isValid: false,
          invalidReason: "underpaid / wrong asset",
        });
      }
      if (url.includes("/platform/v2/x402/settle")) {
        settleCalls += 1;
        return Response.json({ success: true, transaction: "0xdead" });
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    try {
      const { app, resourceServer } = buildProductCancelSettleHarness({
        config: harnessConfig,
        deliveryStub: {
          mode: "observation",
          observation: {
            blockHeight: 1,
            difficulty: "1",
            sourceTimestamp: new Date(),
            source: "public-chain",
          },
          observedAt: new Date(),
        },
      });
      await resourceServer.initialize();

      const challenge = await app.request(
        `https://worker.test${PAID_PRODUCT_PATH}`,
      );
      expect(challenge.status).toBe(402);
      const paymentRequired =
        challenge.headers.get("PAYMENT-REQUIRED") ||
        challenge.headers.get("payment-required");
      const decoded = decodePaymentRequired(paymentRequired);
      const accepts = decoded.accepts as Array<Record<string, unknown>>;
      const accepted = accepts[0];

      const paid = await app.request(`https://worker.test${PAID_PRODUCT_PATH}`, {
        headers: {
          "PAYMENT-SIGNATURE": encodePaymentSignature({
            x402Version: 2,
            resource: decoded.resource,
            accepted,
            payload: { signature: "0xbad" },
          }),
        },
      });

      expect(paid.status).toBe(402);
      expect(verifyCalls).toBeGreaterThanOrEqual(1);
      expect(settleCalls).toBe(0);
      const body = (await paid.json()) as Record<string, unknown>;
      expect(body).not.toHaveProperty("data");
      expect(body).not.toHaveProperty("hashrate_eh_s");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("mocked facilitator: valid payment + handler ≥400 → verify runs, settle cancelled", async () => {
    const originalFetch = globalThis.fetch;
    let settleCalls = 0;
    let verifyCalls = 0;
    globalThis.fetch = (async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.includes("/platform/v2/x402/supported")) {
        return Response.json(CDP_SUPPORTED);
      }
      if (url.includes("/platform/v2/x402/verify")) {
        verifyCalls += 1;
        return Response.json({ isValid: true });
      }
      if (url.includes("/platform/v2/x402/settle")) {
        settleCalls += 1;
        return Response.json({ success: true, transaction: "0xdead" });
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    try {
      const { app, resourceServer } = buildProductCancelSettleHarness({
        config: harnessConfig,
        deliveryStub: { mode: "unavailable" },
      });
      await resourceServer.initialize();

      const challenge = await app.request(
        `https://worker.test${PAID_PRODUCT_PATH}`,
      );
      const paymentRequired =
        challenge.headers.get("PAYMENT-REQUIRED") ||
        challenge.headers.get("payment-required");
      const decoded = decodePaymentRequired(paymentRequired);
      const accepts = decoded.accepts as Array<Record<string, unknown>>;
      const accepted = accepts[0];

      const paid = await app.request(`https://worker.test${PAID_PRODUCT_PATH}`, {
        headers: {
          "PAYMENT-SIGNATURE": encodePaymentSignature({
            x402Version: 2,
            resource: decoded.resource,
            accepted,
            payload: {
              signature: "0x",
              authorization: {
                from: "0x0000000000000000000000000000000000000001",
                to: harnessConfig.payToAddress,
                value: accepted.amount,
                validAfter: "0",
                validBefore: "9999999999",
                nonce: "0xskew",
              },
            },
          }),
        },
      });

      expect(paid.status).toBeGreaterThanOrEqual(400);
      expect(verifyCalls).toBeGreaterThanOrEqual(1);
      expect(settleCalls).toBe(0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("onAfterSettle entitlement reporter fires exactly once per product settle", async () => {
    const posts: Array<{ settle_status: string }> = [];
    const transport: EntitlementTransport = {
      async postSettleEvidence(body) {
        posts.push({ settle_status: body.settle_status });
        return { kind: "granted", payment_id: "pay-1" };
      },
    };
    const client = new EntitlementClient({ enabled: true, transport });
    let hook: ((context: SettleResultContext) => Promise<void>) | undefined;
    const resourceServer = {
      onAfterSettle(h: (context: SettleResultContext) => Promise<void>) {
        hook = h;
        return resourceServer;
      },
    } as unknown as x402ResourceServer;

    attachProductEntitlementReporter(resourceServer, {
      client,
      network: NETWORK_BASE_SEPOLIA,
      productPrice: DEFAULT_PRODUCT_PRICE,
      payTo: harnessConfig.payToAddress,
    });
    expect(hook).toBeTypeOf("function");

    const tx = `0x${"ab".repeat(32)}`;
    const productUrl = `https://terrahash-x402.example${PAID_PRODUCT_PATH}`;
    await hook!({
      paymentPayload: {
        x402Version: 2,
        accepted: {
          scheme: "exact",
          network: NETWORK_BASE_SEPOLIA,
          asset: "USDC",
          amount: "10000",
          payTo: harnessConfig.payToAddress,
          maxTimeoutSeconds: 60,
          extra: {},
        },
        payload: {},
      },
      requirements: {
        scheme: "exact",
        network: NETWORK_BASE_SEPOLIA,
        asset: "USDC",
        amount: "10000",
        payTo: harnessConfig.payToAddress,
        maxTimeoutSeconds: 60,
        extra: {},
      },
      declaredExtensions: {},
      phase: "after-handler",
      transportContext: {
        request: {
          path: PAID_PRODUCT_PATH,
          method: "GET",
          adapter: { getUrl: () => productUrl },
        },
      },
      result: {
        success: true,
        transaction: tx,
        network: NETWORK_BASE_SEPOLIA,
      },
    } as SettleResultContext);

    expect(posts).toHaveLength(1);
    expect(posts[0]?.settle_status).toBe("confirmed");
    expect(PRODUCT_RESOURCE_ID).toBe("btc.network_overview");
  });
});
