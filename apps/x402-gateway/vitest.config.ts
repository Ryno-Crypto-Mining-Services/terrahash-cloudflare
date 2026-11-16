import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "unit",
          include: ["test/env.test.ts"],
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
    ],
  },
});
