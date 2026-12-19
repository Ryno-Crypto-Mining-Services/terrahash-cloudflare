import { test } from "node:test";
import assert from "node:assert/strict";
import { GTM_FRAME_HOSTS, GTM_SCRIPT_HOSTS } from "./tracking.mjs";
import worker from "./worker.js";

test("www host 301s to apex without changing the path", async () => {
  const res = await worker.fetch(
    new Request("https://www.rynocrypto.com/how-it-works"),
    {
      ASSETS: {
        fetch() {
          throw new Error("assets must not run");
        },
      },
    },
  );
  assert.equal(res.status, 301);
  assert.equal(
    res.headers.get("Location"),
    "https://rynocrypto.com/how-it-works",
  );
});

test("www HTTP host 301s to HTTPS apex", async () => {
  const res = await worker.fetch(
    new Request("http://www.rynocrypto.com/beta"),
    {
      ASSETS: {
        fetch() {
          throw new Error("assets must not run");
        },
      },
    },
  );
  assert.equal(res.status, 301);
  assert.equal(res.headers.get("Location"), "https://rynocrypto.com/beta");
});

test("POST /beta is discarded with 303 and no body read", async () => {
  const res = await worker.fetch(
    new Request("https://rynocrypto.com/beta", {
      method: "POST",
      body: "who=secret-org&note=do-not-log",
      headers: { "content-type": "application/x-www-form-urlencoded" },
    }),
    {
      ASSETS: {
        fetch() {
          throw new Error("assets must not run");
        },
      },
    },
  );
  assert.equal(res.status, 303);
  assert.equal(res.headers.get("Location"), "/beta");
});

test("POST /beta/ preserves the discard redirect", async () => {
  const res = await worker.fetch(
    new Request("https://rynocrypto.com/beta/", {
      method: "POST",
      body: "private",
    }),
    {},
  );
  assert.equal(res.status, 303);
  assert.equal(res.headers.get("location"), "/beta");
});

test("beta API intercepted before assets and production stays disabled", async () => {
  const env = {
    ASSETS: {
      fetch() {
        throw Error("must not reach assets");
      },
    },
  };
  assert.equal(
    (
      await worker.fetch(
        new Request("https://rynocrypto.com/beta/submit", {
          method: "POST",
          body: "{}",
        }),
        env,
      )
    ).status,
    503,
  );
  const config = await worker.fetch(
    new Request("https://rynocrypto.com/beta/config"),
    env,
  );
  assert.equal((await config.json()).enabled, false);
});

test("HTML CSP allows Turnstile and GTM/GA4 hosts without unsafe-inline", async () => {
  const res = await worker.fetch(new Request("https://rynocrypto.com/beta"), {
    ASSETS: {
      fetch() {
        return new Response("page");
      },
    },
  });
  const csp = res.headers.get("content-security-policy");
  assert.match(
    csp,
    new RegExp(
      `script-src 'self' https://challenges\\.cloudflare\\.com ${GTM_SCRIPT_HOSTS.replaceAll(
        ".",
        "\\.",
      ).replaceAll("*", "\\*")}`,
    ),
  );
  assert.match(csp, /https:\/\/\*\.googletagmanager\.com/);
  assert.match(csp, /https:\/\/www\.google-analytics\.com/);
  assert.match(csp, /https:\/\/\*\.google-analytics\.com/);
  assert.match(csp, /https:\/\/\*\.analytics\.google\.com/);
  assert.ok(
    csp.includes(
      `frame-src https://challenges.cloudflare.com ${GTM_FRAME_HOSTS}`,
    ),
  );
  assert.ok(!csp.includes("unsafe-inline"));
  assert.ok(!csp.includes("sha256-"));
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
});

test("GET pages go to assets", async () => {
  const res = await worker.fetch(new Request("https://rynocrypto.com/"), {
    ASSETS: {
      fetch() {
        return new Response("ok", { status: 200 });
      },
    },
  });
  assert.equal(res.status, 200);
  assert.equal(await res.text(), "ok");
});

test("conditional asset 304 passes through without re-wrapping its null body", async () => {
  const etag = '"abc"';
  const res = await worker.fetch(
    new Request("https://rynocrypto.com/site.css"),
    {
      ASSETS: {
        fetch() {
          return new Response(null, { status: 304, headers: { ETag: etag } });
        },
      },
    },
  );
  assert.equal(res.status, 304);
  assert.equal(res.headers.get("etag"), etag);
});
