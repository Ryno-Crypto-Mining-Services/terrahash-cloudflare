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
            // Top-level wrangler vars omit the live registry host (fail closed
            // for wrangler dev). Inject the pin only for Miniflare unit tests.
            miniflare: {
              bindings: {
                ALLOWED_REGISTRY_HOST: "mcp-gateway.rynocrypto.com",
              },
            },
          }),
        ],
        test: {
          name: "default",
          include: ["test/**/*.test.ts"],
        },
      },
    ],
  },
});
