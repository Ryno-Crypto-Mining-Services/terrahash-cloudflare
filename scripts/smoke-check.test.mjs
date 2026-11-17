import assert from "node:assert/strict";
import http from "node:http";
import { describe, it } from "node:test";
import {
  APPROVED_SMOKE_HOSTNAME,
  CF_ACCESS_CLIENT_ID_HEADER,
  CF_ACCESS_CLIENT_SECRET_HEADER,
  accessServiceAuthHeaders,
  resolveSmokeHealthUrl,
  smokeFetchInit,
  smokeRequestHeaders,
} from "./lib/smoke-check.mjs";

describe("accessServiceAuthHeaders", () => {
  it("returns none when both credentials are unset", () => {
    assert.deepEqual(accessServiceAuthHeaders({}), { kind: "none" });
    assert.deepEqual(
      accessServiceAuthHeaders({
        CF_ACCESS_CLIENT_ID: "  ",
        CF_ACCESS_CLIENT_SECRET: "",
      }),
      { kind: "none" },
    );
  });

  it("returns pair when both credentials are set", () => {
    assert.deepEqual(
      accessServiceAuthHeaders({
        CF_ACCESS_CLIENT_ID: " client-id ",
        CF_ACCESS_CLIENT_SECRET: " client-secret ",
      }),
      {
        kind: "pair",
        clientId: "client-id",
        clientSecret: "client-secret",
      },
    );
  });

  it("returns incomplete when only one credential is set", () => {
    assert.deepEqual(
      accessServiceAuthHeaders({ CF_ACCESS_CLIENT_ID: "only-id" }),
      { kind: "incomplete" },
    );
    assert.deepEqual(
      accessServiceAuthHeaders({ CF_ACCESS_CLIENT_SECRET: "only-secret" }),
      { kind: "incomplete" },
    );
  });
});

describe("smokeRequestHeaders", () => {
  it("omits headers when auth is none", () => {
    assert.equal(smokeRequestHeaders({ kind: "none" }), undefined);
  });

  it("sets Access service-token headers for a pair", () => {
    assert.deepEqual(
      smokeRequestHeaders({
        kind: "pair",
        clientId: "client-id",
        clientSecret: "client-secret",
      }),
      {
        [CF_ACCESS_CLIENT_ID_HEADER]: "client-id",
        [CF_ACCESS_CLIENT_SECRET_HEADER]: "client-secret",
      },
    );
  });

  it("refuses incomplete credentials", () => {
    assert.throws(
      () => smokeRequestHeaders({ kind: "incomplete" }),
      /both be set or both omitted/,
    );
  });
});

describe("resolveSmokeHealthUrl", () => {
  it("appends /healthz to the approved HTTPS origin", () => {
    assert.equal(
      resolveSmokeHealthUrl(`https://${APPROVED_SMOKE_HOSTNAME}`).href,
      `https://${APPROVED_SMOKE_HOSTNAME}/healthz`,
    );
    assert.equal(
      resolveSmokeHealthUrl(`https://${APPROVED_SMOKE_HOSTNAME}/`).href,
      `https://${APPROVED_SMOKE_HOSTNAME}/healthz`,
    );
  });

  it("rejects missing, non-plain, off-host, or path URLs", () => {
    assert.throws(() => resolveSmokeHealthUrl(undefined), /not configured/);
    assert.throws(
      () => resolveSmokeHealthUrl(`http://${APPROVED_SMOKE_HOSTNAME}`),
      /plain HTTPS/,
    );
    // Build userinfo at runtime so secret-scan does not treat a literal
    // https://user:pass@… fixture as an embedded credential URI.
    const withUserInfo = new URL(`https://${APPROVED_SMOKE_HOSTNAME}`);
    withUserInfo.username = "fixture-user";
    withUserInfo.password = "fixture-pass";
    assert.throws(
      () => resolveSmokeHealthUrl(withUserInfo.href),
      /plain HTTPS/,
    );
    assert.throws(
      () => resolveSmokeHealthUrl("https://evil.example"),
      /hostname must be/,
    );
    assert.throws(
      () => resolveSmokeHealthUrl(`https://${APPROVED_SMOKE_HOSTNAME}/other`),
      /no extra path/,
    );
  });
});

describe("smokeFetchInit", () => {
  it("sets redirect error so Access headers are not followed", () => {
    const init = smokeFetchInit({
      [CF_ACCESS_CLIENT_ID_HEADER]: "client-id",
      [CF_ACCESS_CLIENT_SECRET_HEADER]: "client-secret",
    });
    assert.equal(init.redirect, "error");
    assert.ok(init.signal instanceof AbortSignal);
  });

  it("does not forward CF-Access headers across a 302 Location", async () => {
    const dummyId = "dummy-client-id-NOT-REAL";
    const dummySecret = "dummy-client-secret-NOT-REAL";
    /** @type {{ accessId: string | null, accessSecret: string | null } | null} */
    let attackerSaw = null;

    const attacker = http.createServer((req, res) => {
      attackerSaw = {
        accessId: req.headers["cf-access-client-id"] ?? null,
        accessSecret: req.headers["cf-access-client-secret"] ?? null,
      };
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
    });
    await new Promise((resolve) => attacker.listen(0, "127.0.0.1", resolve));
    const attackerPort = /** @type {import("node:net").AddressInfo} */ (
      attacker.address()
    ).port;

    const origin = http.createServer((_req, res) => {
      res.writeHead(302, {
        Location: `http://127.0.0.1:${attackerPort}/leaked`,
      });
      res.end();
    });
    await new Promise((resolve) => origin.listen(0, "127.0.0.1", resolve));
    const originPort = /** @type {import("node:net").AddressInfo} */ (
      origin.address()
    ).port;

    const headers = smokeRequestHeaders({
      kind: "pair",
      clientId: dummyId,
      clientSecret: dummySecret,
    });

    await assert.rejects(
      () =>
        fetch(
          `http://127.0.0.1:${originPort}/healthz`,
          smokeFetchInit(headers, { timeoutMs: 5_000 }),
        ),
      /fetch failed|redirect/i,
    );
    assert.equal(attackerSaw, null);

    await new Promise((resolve) => attacker.close(resolve));
    await new Promise((resolve) => origin.close(resolve));
  });
});
