import {
  monetizationGatewayMode,
  serviceName,
  settleMode,
  type WorkerEnv,
} from "./env";

/**
 * Public health payload — no credential/arming booleans (AppSec Lead 2).
 */
export function healthPayload(env: WorkerEnv) {
  return {
    status: "ok",
    service: serviceName(env),
    monetization_gateway_mode: monetizationGatewayMode(env),
    x402_settle_mode: settleMode(env),
  };
}
