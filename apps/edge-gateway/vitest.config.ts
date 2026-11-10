import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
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
          include: [
            "test/worker.test.ts",
            "test/headers.test.ts",
            "test/origin.test.ts",
          ],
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
                ORIGIN_BASE_URL: "https://origin.test",
                ORIGIN_AUTH_SECRET: "test-origin-secret",
                ORIGIN_PROXY_PATHS: "/v1/invocations",
                EDGE_TENANT_ID: "local",
                EDGE_PRINCIPAL_ID: "local",
                MONETIZATION_GATEWAY_MODE: "stub",
              },
            },
          }),
        ],
        test: {
          name: "proxy",
          include: ["test/proxy.test.ts"],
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
                ORIGIN_BASE_URL: "https://origin.test",
                ORIGIN_AUTH_SECRET: "test-origin-secret",
                ORIGIN_PROXY_PATHS: "/v1/invocations",
                EDGE_TENANT_ID: "local",
                EDGE_PRINCIPAL_ID: "local",
                MONETIZATION_GATEWAY_MODE: "allowlisted",
              },
            },
          }),
        ],
        test: {
          name: "paid-path",
          include: ["test/paid-path.test.ts"],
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
                ORIGIN_BASE_URL: "https://origin.test",
                ORIGIN_AUTH_SECRET: "test-origin-secret",
                ORIGIN_PROXY_PATHS: "/v1/invocations",
                EDGE_TENANT_ID: "local",
                EDGE_PRINCIPAL_ID: "public-edge",
                MONETIZATION_GATEWAY_MODE: "allowlisted",
              },
            },
          }),
        ],
        test: {
          name: "public-origin",
          include: ["test/public-origin.test.ts"],
        },
      },
    ],
  },
});
