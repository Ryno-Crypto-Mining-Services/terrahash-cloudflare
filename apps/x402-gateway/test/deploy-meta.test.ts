/**
 * Gate 2 DevOps: deploy/version id must be visible on responses + health.
 */

import { describe, expect, it } from "vitest";
import {
  WORKER_VERSION_HEADER,
  WORKER_VERSION_TAG_HEADER,
  attachWorkerDeployHeaders,
  workerVersionId,
} from "../src/deploy-meta";
import worker from "../src/index";
import type { WorkerEnv } from "../src/env";

describe("deploy-meta visibility", () => {
  it("reads version id from CF_VERSION_METADATA", () => {
    expect(
      workerVersionId({
        CF_VERSION_METADATA: { id: "2e5b94be-5aee-41af-9b25-2d3850f491f9" },
      }),
    ).toBe("2e5b94be-5aee-41af-9b25-2d3850f491f9");
    expect(workerVersionId({})).toBeUndefined();
  });

  it("attaches version headers without dropping body", async () => {
    const base = new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
    const wrapped = attachWorkerDeployHeaders(base, {
      CF_VERSION_METADATA: {
        id: "abc-version",
        tag: "gate2-test",
      },
    });
    expect(wrapped.headers.get(WORKER_VERSION_HEADER)).toBe("abc-version");
    expect(wrapped.headers.get(WORKER_VERSION_TAG_HEADER)).toBe("gate2-test");
    expect(await wrapped.json()).toEqual({ ok: true });
  });

  it("healthz includes worker_version and deploy header", async () => {
    const env = {
      SERVICE_NAME: "x402-gateway",
      MONETIZATION_GATEWAY_MODE: "stub",
      X402_SETTLE_MODE: "stub",
      CF_VERSION_METADATA: { id: "health-version-1" },
    } as WorkerEnv;
    const res = await worker.fetch(
      new Request("https://example.test/healthz"),
      env,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get(WORKER_VERSION_HEADER)).toBe("health-version-1");
    const body = (await res.json()) as { worker_version?: string };
    expect(body.worker_version).toBe("health-version-1");
  });
});
