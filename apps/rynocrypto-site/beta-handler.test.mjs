import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createBetaHandler,
  createDevLimiter,
  verifyTurnstile,
  MAX_BODY_BYTES,
} from "./beta-handler.mjs";

const fields = {
  email: "person@example.com",
  phone: "",
  company: "",
  operation: "",
  website: "",
  "cf-turnstile-response": "fixture-token",
};
const dev = { BETA_DEV_STUB: "true" };
function request(
  data = fields,
  { host = "localhost:8787", headers = {}, method = "POST", raw } = {},
) {
  return new Request(`http://${host}/beta/submit`, {
    method,
    headers: {
      origin: `http://${host}`,
      "content-type": "application/json",
      ...headers,
    },
    ...(method === "GET" ? {} : { body: raw ?? JSON.stringify(data) }),
  });
}
const handle = () => createBetaHandler();
test("production always disabled, including localhost false flag and remote true flag", async () => {
  for (const [env, host] of [
    [{}, "localhost:8787"],
    [{ BETA_DEV_STUB: "false" }, "localhost:8787"],
    [dev, "rynocrypto.com"],
    [{ BETA_DEV_STUB: true }, "localhost:8787"],
  ]) {
    const res = await handle()(request(fields, { host }), env);
    assert.equal(res.status, 503);
    assert.equal((await res.json()).ok, false);
  }
});
test("dev result is explicit non-persistent validation; absent optional fields accepted", async () => {
  for (const host of ["localhost:8787", "127.0.0.1:8787", "[::1]:8787"]) {
    const res = await handle()(
      request(
        { email: fields.email, "cf-turnstile-response": "fixture" },
        { host },
      ),
      dev,
    );
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {
      ok: true,
      persistent: false,
      message: "Development validation only. Nothing was stored or sent.",
    });
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.match(
      res.headers.get("content-security-policy"),
      /default-src 'none'/,
    );
  }
});
test("strict fields, bounds, email and honeypot reject without echoing PII", async () => {
  for (const data of [
    null,
    [],
    { ...fields, extra: "x" },
    { ...fields, email: "bad" },
    { ...fields, email: "a@b" },
    { ...fields, email: "a\n@example.com" },
    { ...fields, email: "x".repeat(255) },
    { ...fields, phone: 123 },
    { ...fields, phone: "x".repeat(51) },
    { ...fields, company: "x".repeat(201) },
    { ...fields, operation: "x".repeat(2001) },
    { ...fields, website: "bot" },
    { ...fields, "cf-turnstile-response": "" },
    { ...fields, "cf-turnstile-response": "x".repeat(2049) },
  ]) {
    const res = await handle()(request(data), dev);
    assert.equal(res.status, 400);
    assert.ok(!(await res.text()).includes(fields.email));
  }
});
test("URL encoded body accepted; duplicates, malformed JSON, unsupported types rejected", async () => {
  assert.equal(
    (
      await handle()(
        request(fields, {
          raw: new URLSearchParams(fields).toString(),
          headers: {
            "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
          },
        }),
        dev,
      )
    ).status,
    200,
  );
  for (const [raw, type, status] of [
    ["email=a&email=b", "application/x-www-form-urlencoded", 400],
    ["{", "application/json", 400],
    ["x", "text/plain", 415],
  ]) {
    assert.equal(
      (
        await handle()(
          request(fields, { raw, headers: { "content-type": type } }),
          dev,
        )
      ).status,
      status,
    );
  }
});
test("CSRF requires exact origin, matching Host when supplied, same-origin metadata", async () => {
  for (const headers of [
    { origin: "" },
    { origin: "null" },
    { origin: "http://evil.example" },
    { origin: "http://localhost:8787/path" },
    { host: "evil.example" },
    { "sec-fetch-site": "cross-site" },
    { "sec-fetch-site": "same-site" },
  ]) {
    assert.equal(
      (await handle()(request(fields, { headers }), dev)).status,
      403,
    );
  }
  const missing = request();
  missing.headers.delete("origin");
  assert.equal((await handle()(missing, dev)).status, 403);
});
test("streaming size limit ignores dishonest length and cancels overflow", async () => {
  for (const length of [null, "1", String(MAX_BODY_BYTES + 1)]) {
    let cancelled = false;
    const stream = new ReadableStream({
      start(c) {
        c.enqueue(new Uint8Array(MAX_BODY_BYTES));
        c.enqueue(new Uint8Array(1));
      },
      cancel() {
        cancelled = true;
      },
    });
    const req = new Request("http://localhost:8787/beta/submit", {
      method: "POST",
      body: stream,
      duplex: "half",
      headers: {
        origin: "http://localhost:8787",
        "content-type": "application/json",
        ...(length ? { "content-length": length } : {}),
      },
    });
    assert.equal((await handle()(req, dev)).status, 413);
    if (length !== String(MAX_BODY_BYTES + 1)) assert.equal(cancelled, true);
  }
});
test("invalid encoding and invalid declared lengths fail closed", async () => {
  assert.equal(
    (
      await handle()(
        request(fields, { headers: { "content-length": "nope" } }),
        dev,
      )
    ).status,
    400,
  );
  const req = request(fields, { headers: { "content-encoding": "gzip" } });
  assert.equal((await handle()(req, dev)).status, 415);
});
test("methods and metadata route never delegate or expose secrets", async () => {
  assert.equal(
    (await handle()(request(fields, { method: "GET" }), dev)).status,
    405,
  );
  for (const env of [{ SECRET: "secret" }, { ...dev, SECRET: "secret" }]) {
    const res = await handle()(
      new Request("http://localhost:8787/beta/config"),
      env,
    );
    assert.equal((await res.json()).enabled, env.BETA_DEV_STUB === "true");
  }
});
test("bounded isolate-local limiter rejects capacity, bursts, expires using injected clock", () => {
  let now = 0;
  const limiter = createDevLimiter({
    clock: () => now,
    maxEntries: 2,
    limit: 2,
    windowMs: 100,
  });
  assert.equal(limiter.allow("a"), true);
  assert.equal(limiter.allow("a"), true);
  assert.equal(limiter.allow("a"), false);
  assert.equal(limiter.allow("b"), true);
  assert.equal(limiter.allow("c"), false);
  now = 100;
  assert.equal(limiter.allow("c"), true);
  assert.equal(limiter.allow("a"), true);
});
test("handler uses limiter and injected verifier without network", async () => {
  const handler = createBetaHandler({
    limiter: createDevLimiter({ limit: 1 }),
    verify: async () => false,
  });
  assert.equal((await handler(request(), dev)).status, 400);
  assert.equal((await handler(request(), dev)).status, 429);
});
test("Turnstile helper validates hostname/action and handles failure fixtures", async () => {
  const good = { success: true, hostname: "localhost", action: "beta" };
  for (const [result, expected] of [
    [good, true],
    [{ ...good, success: false }, false],
    [{ ...good, hostname: "evil" }, false],
    [{ ...good, action: "other" }, false],
  ]) {
    assert.equal(
      await verifyTurnstile({
        secret: "fixture-secret",
        token: "fixture",
        hostname: "localhost",
        action: "beta",
        fetchImpl: async (url, init) => {
          assert.equal(
            url,
            "https://challenges.cloudflare.com/turnstile/v0/siteverify",
          );
          assert.equal(init.method, "POST");
          return Response.json(result);
        },
      }),
      expected,
    );
  }
  for (const fetchImpl of [
    async () => {
      throw Error("network");
    },
    async () => new Response("broken"),
    async () => new Response("{}", { status: 500 }),
  ]) {
    assert.equal(
      await verifyTurnstile({
        secret: "fixture",
        token: "fixture",
        hostname: "localhost",
        action: "beta",
        fetchImpl,
      }),
      false,
    );
  }
});
test("exact byte boundary accepted, multi-byte overflow rejected, and bad UTF-8 rejected", async () => {
  const raw = JSON.stringify(fields);
  const padded =
    raw + " ".repeat(MAX_BODY_BYTES - new TextEncoder().encode(raw).length);
  assert.equal(
    (await handle()(request(fields, { raw: padded }), dev)).status,
    200,
  );
  assert.equal(
    (
      await handle()(
        request(fields, {
          raw: padded + "é",
          headers: { "content-length": "1" },
        }),
        dev,
      )
    ).status,
    413,
  );
  const req = new Request("http://localhost:8787/beta/submit", {
    method: "POST",
    body: new Uint8Array([255]),
    headers: {
      origin: "http://localhost:8787",
      "content-type": "application/json",
    },
  });
  assert.equal((await handle()(req, dev)).status, 400);
});

test("request paths make no live calls or PII logs, including dev success", async (t) => {
  const network = t.mock.method(globalThis, "fetch", () => {
    throw Error("Live calls forbidden");
  });
  const logs = ["log", "error", "warn", "info", "debug"].map((name) =>
    t.mock.method(console, name, () => {}),
  );
  assert.equal((await handle()(request(), dev)).status, 200);
  assert.equal(
    (await handle()(request({ ...fields, website: "bot" }), dev)).status,
    400,
  );
  assert.equal((await handle()(request(), {})).status, 503);
  assert.equal(network.mock.callCount(), 0);
  for (const log of logs) assert.equal(log.mock.callCount(), 0);
});

test("unsupported API methods advertise exact allowed method", async () => {
  for (const path of ["/beta/config", "/beta/submit"]) {
    for (const method of ["HEAD", "OPTIONS", "PUT", "DELETE"]) {
      const res = await handle()(
        new Request("http://localhost:8787" + path, { method }),
        dev,
      );
      assert.equal(res.status, 405);
      assert.equal(
        res.headers.get("allow"),
        path.endsWith("config") ? "GET" : "POST",
      );
    }
  }
  const res = await handle()(
    new Request("http://localhost.evil/beta/config"),
    dev,
  );
  assert.equal((await res.json()).enabled, false);
});

test("Turnstile helper times out even when injected fetch ignores abort; missing token never fetches", async () => {
  let signal;
  assert.equal(
    await verifyTurnstile({
      secret: "fixture",
      token: "fixture",
      hostname: "localhost",
      action: "beta",
      timeoutMs: 5,
      fetchImpl: async (_, init) => {
        signal = init.signal;
        return new Promise(() => {});
      },
    }),
    false,
  );
  assert.equal(signal.aborted, true);
  assert.equal(
    await verifyTurnstile({
      secret: "fixture",
      token: "",
      hostname: "localhost",
      action: "beta",
      fetchImpl() {
        throw Error("must not run");
      },
    }),
    false,
  );
});
