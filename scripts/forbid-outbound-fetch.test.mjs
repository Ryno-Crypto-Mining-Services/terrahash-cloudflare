import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";
import {
  assertNoOutboundFetch,
  findOutboundFetchCalls,
} from "./lib/forbid-outbound-fetch.mjs";

describe("forbid-outbound-fetch", () => {
  it("allows the Workers async fetch handler definition", () => {
    const source = `
export default {
  async fetch(request, env) {
    return new Response("ok");
  },
};
`;
    assert.deepEqual(findOutboundFetchCalls(source), []);
    assert.doesNotThrow(() => assertNoOutboundFetch(source));
  });

  it("flags return fetch(request)", () => {
    const source = `
export default {
  async fetch(request, env) {
    return fetch(request);
  },
};
`;
    const findings = findOutboundFetchCalls(source);
    assert.equal(findings.length, 1);
    assert.match(findings[0].snippet, /^fetch\s*\(\s*request/);
    assert.throws(
      () => assertNoOutboundFetch(source, "fixture"),
      /must not call fetch/,
    );
  });

  it("flags return fetch(url, init)", () => {
    const source = `
export default {
  async fetch(request, env) {
    const url = "https://example.test";
    return fetch(url, { method: "GET" });
  },
};
`;
    const findings = findOutboundFetchCalls(source);
    assert.equal(findings.length, 1);
    assert.match(findings[0].snippet, /^fetch\s*\(\s*url/);
  });

  it("flags await fetch and globalThis.fetch", () => {
    const awaited = `async function go() { await fetch("https://x"); }`;
    const globaled = `globalThis.fetch(request)`;
    assert.equal(findOutboundFetchCalls(awaited).length, 1);
    assert.equal(findOutboundFetchCalls(globaled).length, 1);
  });

  it("flags env.BINDING.fetch and aliased g.fetch (Lead 1 regression)", () => {
    const binding = `
export default {
  async fetch(request, env) {
    return env.ORIGIN.fetch(request);
  },
};
`;
    const aliased = `
export async function handle(g, request) {
  return g.fetch(request);
}
`;
    assert.equal(findOutboundFetchCalls(binding).length, 1);
    assert.throws(
      () => assertNoOutboundFetch(binding, "fixture"),
      /must not call fetch/,
    );
    assert.equal(findOutboundFetchCalls(aliased).length, 1);
  });

  it('flags globalThis["fetch"] bracket bypass', () => {
    const source = `globalThis["fetch"](request)`;
    assert.equal(findOutboundFetchCalls(source).length, 1);
  });

  it("allows only exact app.fetch method calls", () => {
    const allowed = `
export async function handle(app, request, env) {
  return app.fetch(request, env);
}
`;
    assert.deepEqual(findOutboundFetchCalls(allowed), []);

    const notApp = `
export async function handle(paidApp, request, env) {
  return paidApp.fetch(request, env);
}
`;
    assert.equal(findOutboundFetchCalls(notApp).length, 1);
  });

  it("passes the checked-in x402-gateway Worker sources", async () => {
    const files = ["index.ts", "cdp.ts", "env.ts", "health.ts", "response.ts"];
    for (const name of files) {
      const worker = await readFile(
        new URL(`../apps/x402-gateway/src/${name}`, import.meta.url),
        "utf8",
      );
      assert.doesNotThrow(() =>
        assertNoOutboundFetch(worker, `apps/x402-gateway/src/${name}`),
      );
    }
  });
});
