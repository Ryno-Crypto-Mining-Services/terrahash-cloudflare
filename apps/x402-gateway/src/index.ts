/**
 * TerraHash x402 gateway Worker — dual-mode.
 *
 * Default: health stub (MG Path A placeholder; MONETIZATION_GATEWAY_MODE=stub).
 * Interim: Coinbase CDP Path B when X402_SETTLE_MODE=cdp and Elvis sets secrets.
 * Future: MG Path A remains the Phase B primary settle design.
 *
 * Deployable without settling. No paid-origin proxy. No homemade facilitator.
 */

import { handleCdpRequest } from "./cdp";
import { settleMode, type WorkerEnv } from "./env";
import { healthPayload } from "./health";
import { jsonResponse, textResponse } from "./response";

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const requestId = crypto.randomUUID();
    const url = new URL(request.url);

    if (url.pathname === "/healthz") {
      if (request.method !== "GET") {
        return textResponse("", 405, requestId, { Allow: "GET" });
      }
      return jsonResponse(healthPayload(env), 200, requestId);
    }

    if (settleMode(env) === "cdp") {
      const cdpResponse = await handleCdpRequest(request, env, requestId);
      if (cdpResponse) {
        return cdpResponse;
      }
    }

    // Payment and invoke paths stay closed in stub mode. Autopilot
    // edge-gateway owns /v1/invocations. MG Path A prices at the zone later.
    return textResponse("Not Found", 404, requestId);
  },
};
