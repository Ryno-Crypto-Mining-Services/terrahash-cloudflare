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
          include: ["test/worker.test.ts"],
        },
      },
    ],
  },
});
