/**
 * TerraHash x402 gateway Worker — dual-mode.
 *
 * Default: health stub (MG Path A placeholder; MONETIZATION_GATEWAY_MODE=stub).
 * Interim: Coinbase CDP Path B when X402_SETTLE_MODE=cdp and Elvis sets secrets.
 * Future: MG Path A remains the Phase B primary settle design.
 *
 * Deployable without settling. No homemade facilitator.
 *
 * MVP (ADR-x402-registry-gateway-mvp): may forward paid per-session MCP/agent
 * traffic to a single allowlisted REGISTRY_GATEWAY_BASE_URL after CDP verify
 * + Layer B session checks + Keycloak client_credentials (Layer A).
 * The Autopilot origin-base-url binding remains forbidden on this Worker (no
 * open paid-origin proxy / caller-supplied upstream host). IdP product is
 * Keycloak; realm/hostnames are bindings.
 */

import { handleCdpRequest } from "./cdp";
import {
  idpClientAssertion,
  idpClientSecret,
  keycloakTokenUrl,
  paymentContextAud,
  paymentContextSigningKey,
  registryGatewayBaseUrl,
  sessionSigningKey,
  settleMode,
  type WorkerEnv,
} from "./env";
import { healthPayload } from "./health";
import {
  defaultKeycloakClientId,
  KeycloakClientCredentials,
} from "./idp/keycloak";
import { PAID_ROUTE_ROWS } from "./paid-routes-data";
import { jsonResponse, textResponse } from "./response";
import {
  createStubPaymentGate,
  handlePaidSessionRequest,
  InMemorySessionStoreSingleton,
  matchPaidSessionPath,
} from "./session-runtime";
import { RegistryGatewayForwarder } from "./upstream/registryGateway";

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

    // Per-session MCP/agent sale (ADR). Stub settle → 404 on open; enabled
    // rows still 404 until CDP + Keycloak + session signing are armed in tests
    // or a future founder-approved arm path.
    if (matchPaidSessionPath(url.pathname)) {
      const baseUrl = registryGatewayBaseUrl(env);
      const tokenUrl = keycloakTokenUrl(env);
      const signingKey = sessionSigningKey(env);

      // Without allowlisted upstream + Keycloak token URL + session key,
      // keep fail-closed 404 (matches stub default; no 402 leak for disabled ops).
      if (!baseUrl || !tokenUrl || !signingKey || settleMode(env) === "stub") {
        return textResponse("Not Found", 404, requestId);
      }

      try {
        const forwarder = new RegistryGatewayForwarder({
          baseUrl,
          paymentAud: paymentContextAud(env),
          signingKey: paymentContextSigningKey(env) || undefined,
        });
        const response = await handlePaidSessionRequest(request, requestId, {
          rows: PAID_ROUTE_ROWS,
          store: InMemorySessionStoreSingleton,
          forwarder,
          idpFor: (kind, scope) =>
            new KeycloakClientCredentials({
              tokenUrl,
              kind,
              scope,
              clientId: defaultKeycloakClientId(kind),
              clientSecret: idpClientSecret(env) || undefined,
              clientAssertion: idpClientAssertion(env) || undefined,
            }),
          paymentGate: createStubPaymentGate(),
          sessionSigningKey: signingKey,
        });
        if (response) {
          return response;
        }
      } catch {
        return jsonResponse({ error: "service_unavailable" }, 503, requestId);
      }
    }

    // Payment and invoke paths stay closed in stub mode. Autopilot
    // edge-gateway owns /v1/invocations. MG Path A prices at the zone later.
    return textResponse("Not Found", 404, requestId);
  },
};
