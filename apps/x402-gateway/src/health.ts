import {
  cdpCredentialsPresent,
  monetizationGatewayMode,
  pathBArmed,
  serviceName,
  settleMode,
  type WorkerEnv,
} from "./env";

export function healthPayload(env: WorkerEnv) {
  const mode = settleMode(env);
  return {
    status: "ok",
    service: serviceName(env),
    monetization_gateway_mode: monetizationGatewayMode(env),
    x402_settle_mode: mode,
    path_b_armed: pathBArmed(env),
    cdp_credentials_present: cdpCredentialsPresent(env),
  };
}
