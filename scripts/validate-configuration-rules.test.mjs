import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { assertDesiredState } from "./validate-configuration-rules.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const desiredPath = join(
  root,
  "infra/configuration-rules/mcp-gateway-token-bic/desired-state.json",
);

async function loadDesired() {
  return JSON.parse(await readFile(desiredPath, "utf8"));
}

test("committed desired-state passes narrow-scope checks", async () => {
  assertDesiredState(await loadDesired());
});

test("rejects broadened host expression", async () => {
  const desired = await loadDesired();
  desired.rule.expression =
    '(http.host eq "mcp-gateway.rynocrypto.com" or http.host eq "www.rynocrypto.com") and http.request.method eq "POST" and ends_with(http.request.uri.path, "/protocol/openid-connect/token")';
  assert.throws(() => assertDesiredState(desired), /expression|http\.host/);
});

test("rejects scope host change even if expression matches it", async () => {
  const desired = await loadDesired();
  desired.scope.host_exact = "www.rynocrypto.com";
  desired.rule.expression =
    '(http.host eq "www.rynocrypto.com" and http.request.method eq "POST" and ends_with(http.request.uri.path, "/protocol/openid-connect/token"))';
  assert.throws(() => assertDesiredState(desired), /host_exact/);
});

test("rejects extra set_config keys", async () => {
  const desired = await loadDesired();
  desired.rule.action_parameters.security_level = "essentially_off";
  assert.throws(() => assertDesiredState(desired), /action_parameters/);
});

test("rejects allowlist widen in desired-state", async () => {
  const desired = await loadDesired();
  desired.scope.allowed_action_parameter_keys = ["bic", "security_level"];
  desired.rule.action_parameters.security_level = "essentially_off";
  assert.throws(
    () => assertDesiredState(desired),
    /allowed_action_parameter_keys|action_parameters/,
  );
});

test("rejects bic true", async () => {
  const desired = await loadDesired();
  desired.rule.action_parameters.bic = true;
  assert.throws(() => assertDesiredState(desired), /bic/);
});
