import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

const dummyPayTo = "0x00000000000000000000000000000000000000aA";
// Throwaway 64-byte Ed25519 key material (base64) for local JWT signing only.
// Not a real CDP credential; facilitator /supported is mocked in the test.
const dummyCdpSecret =
  "z3s4WbEXpCRXRDuPhKCAiFUM0WuH7yo8e2f6dLg7glbWWIeJQfMAjjeCYRear2OXeaP7QPivg2De/9g6tm1axw==";

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "unit",
          include: [
            "test/env.test.ts",
            "test/discovery.test.ts",
            "test/option-b-contract.test.ts",
            "test/product-delivery.test.ts",
            "test/public-chain.test.ts",
            "test/settle-evidence.test.ts",
            "test/entitlement-report.test.ts",
            "test/session-mvp.test.ts",
            "test/prearm-appsec-residuals.test.ts",
            "test/appsec-pr51-leads.test.ts",
            "test/appsec-pr53-leads.test.ts",
            "test/appsec-pr54-leads.test.ts",
            "test/appsec-pr55-leads.test.ts",
            "test/idp-assertion.test.ts",
            "test/durable-session-store.test.ts",
            "test/obo-subject-scope.test.ts",
            "test/appsec-x402-version-skew.test.ts",
          ],
          environment: "node",
        },
      },
      {
        plugins: [
          cloudflareTest({
            wrangler: {
              configPath: "./wrangler.json",
            },
          }),
        ],
        test: {
          name: "default",
          include: ["test/worker.test.ts"],
        },
      },
      {
        plugins: [
          cloudflareTest({
            wrangler: {
              configPath: "./wrangler.json",
            },
            miniflare: {
              bindings: {
                X402_SETTLE_MODE: "cdp",
                MONETIZATION_GATEWAY_MODE: "stub",
                SERVICE_NAME: "x402-gateway",
              },
            },
          }),
        ],
        test: {
          name: "cdp-unconfigured",
          include: ["test/cdp-unconfigured.test.ts"],
        },
      },
      {
        plugins: [
          cloudflareTest({
            wrangler: {
              configPath: "./wrangler.json",
            },
            miniflare: {
              bindings: {
                X402_SETTLE_MODE: "cdp",
                MONETIZATION_GATEWAY_MODE: "stub",
                SERVICE_NAME: "x402-gateway",
                X402_NETWORK: "eip155:84532",
                X402_PRICE: "$0.01",
                X402_PRODUCT_PRICE: "$0.01",
                X402_MAINNET_OPT_IN: "false",
                X402_PRODUCT_ENABLED: "false",
                X402_PRODUCT_DELIVERY_READY: "false",
                CDP_API_KEY: "organizations/test/apiKeys/test-key-id",
                CDP_API_SECRET: dummyCdpSecret,
                PAY_TO_ADDRESS: dummyPayTo,
              },
            },
          }),
        ],
        test: {
          name: "cdp-armed",
          include: ["test/cdp-armed.test.ts"],
        },
      },
    ],
  },
});
