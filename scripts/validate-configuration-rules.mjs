import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const defaultDesiredPath = new URL(
  "../infra/configuration-rules/mcp-gateway-token-bic/desired-state.json",
  import.meta.url,
);

export function assertDesiredState(desired) {
  const scope = desired.scope;
  const rule = desired.rule;
  const ruleset = desired.ruleset;

  if (desired.zone_name !== "rynocrypto.com") {
    throw new Error(
      "ENG-60 desired-state zone_name must remain rynocrypto.com.",
    );
  }
  if (!/^[0-9a-f]{32}$/i.test(desired.zone_id ?? "")) {
    throw new Error("ENG-60 desired-state zone_id must be a 32-char hex id.");
  }
  if (ruleset?.phase !== "http_config_settings" || ruleset?.kind !== "zone") {
    throw new Error(
      "ENG-60 ruleset must be kind=zone phase=http_config_settings.",
    );
  }
  if (rule?.action !== "set_config") {
    throw new Error("ENG-60 rule action must be set_config.");
  }
  if (rule?.enabled !== true) {
    throw new Error("ENG-60 rule must be enabled in desired-state.");
  }

  const params = rule?.action_parameters ?? {};
  const paramKeys = Object.keys(params).sort();
  const allowed = [...(scope?.allowed_action_parameter_keys ?? [])].sort();
  if (JSON.stringify(paramKeys) !== JSON.stringify(allowed)) {
    throw new Error(
      `ENG-60 action_parameters keys must be exactly [${allowed.join(", ")}]; got [${paramKeys.join(", ")}].`,
    );
  }
  if (params.bic !== false || scope?.bic_must_be !== false) {
    throw new Error("ENG-60 must set bic=false only (no zone-wide BIC off).");
  }

  const expression = rule?.expression ?? "";
  const host = scope?.host_exact;
  const method = scope?.method_exact;
  const pathSuffix = scope?.path_suffix;
  if (!host || !method || !pathSuffix) {
    throw new Error(
      "ENG-60 scope.host_exact/method_exact/path_suffix required.",
    );
  }
  if ((expression.match(/http\.host eq/g) || []).length !== 1) {
    throw new Error(
      "ENG-60 expression must reference exactly one http.host eq.",
    );
  }

  const expectedExpression = `(http.host eq "${host}" and http.request.method eq "${method}" and ends_with(http.request.uri.path, "${pathSuffix}"))`;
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
