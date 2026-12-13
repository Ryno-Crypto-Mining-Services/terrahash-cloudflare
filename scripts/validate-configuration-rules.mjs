import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const defaultDesiredPath = new URL(
  "../infra/configuration-rules/mcp-gateway-token-bic/desired-state.json",
  import.meta.url,
);

/** Fixed ENG-60 policy — not read from desired-state (file cannot widen itself). */
const APPROVED = Object.freeze({
  zoneName: "rynocrypto.com",
  host: "mcp-gateway.rynocrypto.com",
  method: "POST",
  pathSuffix: "/protocol/openid-connect/token",
  action: "set_config",
  allowedActionParameterKeys: Object.freeze(["bic"]),
  bic: false,
  rulesetKind: "zone",
  rulesetPhase: "http_config_settings",
});

export function assertDesiredState(desired) {
  const scope = desired.scope;
  const rule = desired.rule;
  const ruleset = desired.ruleset;

  if (desired.zone_name !== APPROVED.zoneName) {
    throw new Error(
      `ENG-60 desired-state zone_name must remain ${APPROVED.zoneName}.`,
    );
  }
  if (!/^[0-9a-f]{32}$/i.test(desired.zone_id ?? "")) {
    throw new Error("ENG-60 desired-state zone_id must be a 32-char hex id.");
  }
  if (
    ruleset?.phase !== APPROVED.rulesetPhase ||
    ruleset?.kind !== APPROVED.rulesetKind
  ) {
    throw new Error(
      `ENG-60 ruleset must be kind=${APPROVED.rulesetKind} phase=${APPROVED.rulesetPhase}.`,
    );
  }
  if (rule?.action !== APPROVED.action) {
    throw new Error(`ENG-60 rule action must be ${APPROVED.action}.`);
  }
  if (rule?.enabled !== true) {
    throw new Error("ENG-60 rule must be enabled in desired-state.");
  }

  if (scope?.host_exact !== APPROVED.host) {
    throw new Error(`ENG-60 scope.host_exact must be ${APPROVED.host}.`);
  }
  if (scope?.method_exact !== APPROVED.method) {
    throw new Error(`ENG-60 scope.method_exact must be ${APPROVED.method}.`);
  }
  if (scope?.path_suffix !== APPROVED.pathSuffix) {
    throw new Error(`ENG-60 scope.path_suffix must be ${APPROVED.pathSuffix}.`);
  }
  if (scope?.bic_must_be !== APPROVED.bic) {
    throw new Error("ENG-60 scope.bic_must_be must be false.");
  }

  const declaredAllowed = [
    ...(scope?.allowed_action_parameter_keys ?? []),
  ].sort();
  const approvedAllowed = [...APPROVED.allowedActionParameterKeys].sort();
  if (JSON.stringify(declaredAllowed) !== JSON.stringify(approvedAllowed)) {
    throw new Error(
      `ENG-60 scope.allowed_action_parameter_keys must be exactly [${approvedAllowed.join(", ")}].`,
    );
  }

  const params = rule?.action_parameters ?? {};
  const paramKeys = Object.keys(params).sort();
  if (JSON.stringify(paramKeys) !== JSON.stringify(approvedAllowed)) {
    throw new Error(
      `ENG-60 action_parameters keys must be exactly [${approvedAllowed.join(", ")}]; got [${paramKeys.join(", ")}].`,
    );
  }
  if (params.bic !== APPROVED.bic) {
    throw new Error("ENG-60 must set bic=false only (no zone-wide BIC off).");
  }

  const expression = rule?.expression ?? "";
  if ((expression.match(/http\.host eq/g) || []).length !== 1) {
    throw new Error(
      "ENG-60 expression must reference exactly one http.host eq.",
    );
  }

  const expectedExpression = `(http.host eq "${APPROVED.host}" and http.request.method eq "${APPROVED.method}" and ends_with(http.request.uri.path, "${APPROVED.pathSuffix}"))`;
  if (expression !== expectedExpression) {
    throw new Error(
      `ENG-60 expression drifted from narrow contract.\nExpected: ${expectedExpression}\nActual:   ${expression}`,
    );
  }
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  const override = process.env.CONFIGURATION_RULES_DESIRED_STATE;
  const desiredPath = override ? pathToFileURL(override) : defaultDesiredPath;
  const desired = JSON.parse(await readFile(desiredPath, "utf8"));
  assertDesiredState(desired);
  console.log(
    "validate-configuration-rules: ENG-60 mcp-gateway token BIC exception scope OK",
  );
}
