/**
 * TerraHash x402 gateway Worker — dual-mode.
 *
 * Default: health stub (MG Path A placeholder; MONETIZATION_GATEWAY_MODE=stub).
 * Interim: Coinbase CDP Path B when X402_SETTLE_MODE=cdp and Elvis sets secrets.
 * Future: MG Path A remains the Phase B primary settle design.
 *
 * Deployable without settling. No homemade facilitator.
 *
 * MVP (ADR-x402-registry-gateway-mvp): may forward paid per-call MCP/agent
 * traffic to a single allowlisted REGISTRY_GATEWAY_BASE_URL after CDP verify
 * + Keycloak client_credentials (Layer A). Each tools/call settles its own
 * Exact payment ($0.005 / 5000 atomic when armed). SESSION_LEDGER records
 * spent paydigests (and uncharged-failure claims) for cross-isolate replay
 * defense; it is not a product call-cap / session meter. The Autopilot
 * origin-base-url binding remains forbidden on this Worker (no open
 * paid-origin proxy / caller-supplied upstream host). IdP product is
 * Keycloak; realm/hostnames are bindings.
 */

import { handleCdpRequest } from "./cdp";
import {
  createCdpSessionPaymentGate,
  paidSessionResourcePath,
} from "./cdp-session-gate";
import {
  attachWorkerDeployHeaders,
  logWorkerDeployEvent,
  workerVersionId,
} from "./deploy-meta";
import { SessionStoreUnavailableError } from "./durable-session-store";
import {
  createPaidUndeliveredReporter,
  createSessionGrantEntitlementReporter,
  resolveEntitlementClientFromEnv,
} from "./entitlement-report";
import {
  idpClientIdForKind,
  idpClientSecretForKind,
  idpJwksKidForKind,
  idpPrivateKeyForKind,
  keycloakIssuer,
  keycloakTokenUrl,
  MAINNET_PAID_MCP_SESSION_PRICE,
  NETWORK_BASE_MAINNET,
  mcpEventStreamChallengeReturns200,
  paidMcpBtcInsightsEnabled,
  paidMcpSessionSettleEnabled,
  paymentContextAud,
  paymentContextSigningKey,
  registryGatewayBaseUrl,
  resolveCdpConfig,
  resolveConfiguredNetwork,
  sessionSigningKey,
  settleMode,
  type Caip2Network,
  type WorkerEnv,
} from "./env";
import { healthPayload } from "./health";
import { paidRouteBlockedOnWorkersDev } from "./paid-host";
import {
  defaultKeycloakClientId,
  KeycloakClientCredentials,
  type KeycloakWorkerKind,
} from "./idp/keycloak";
import { withPaidRouteEnvOverrides } from "./paid-routes";
import { PAID_ROUTE_ROWS } from "./paid-routes-data";
import { jsonResponse, textResponse } from "./response";
import {
  OPENAPI_JSON_PATH,
  WELL_KNOWN_X402_PATH,
  buildOpenApiDocument,
  buildWellKnownX402Document,
  originFromRequestUrl,
} from "./sealkeeper-publish";
import { SessionLedgerDO } from "./session-ledger-do";
import {
  createChallengeOnlyPaymentGate,
  createStubPaymentGate,
  handlePaidSessionRequest,
  matchPaidSessionPath,
  resolveWorkerSessionStore,
} from "./session-runtime";
import { RegistryGatewayForwarder } from "./upstream/registryGateway";
import {
  hasRegistryGatewayFetcher,
  registryTransportIsolated,
  resolvePaidRegistryFetchImpl,
} from "./upstream/transport";

/** Exported for wrangler when SESSION_LEDGER binding is enabled (production). */
export { SessionLedgerDO };

/**
 * Isolate-local Keycloak clients keyed by kind+clientId. Reusing the client
 * preserves its in-memory token cache across paid requests in the same isolate.
 * Per-request mint scope (path + mcp-gateway-web-obo-subject) is passed to
 * getAccessToken (cache keyed by that assembled scope string).
 */
const keycloakClientsByKind = new Map<string, KeycloakClientCredentials>();

/** Exported for AppSec/unit tests (mocked token endpoint only). */
export function keycloakClientFor(
  env: WorkerEnv,
  kind: KeycloakWorkerKind,
  scope: string,
): KeycloakClientCredentials {
  const tokenUrl = keycloakTokenUrl(env);
  const override = idpClientIdForKind(env, kind);
  const clientId = override || defaultKeycloakClientId(kind);
  const cacheKey = `${kind}|${clientId}|${tokenUrl}`;
  let client = keycloakClientsByKind.get(cacheKey);
  if (!client) {
    const privateKeyPem = idpPrivateKeyForKind(env, kind) || undefined;
    const privateKeyKid = idpJwksKidForKind(env, kind) || undefined;
    client = new KeycloakClientCredentials({
      tokenUrl,
      issuer: keycloakIssuer(env) || undefined,
      kind,
      // Placeholder; getAccessToken always receives assembleKeycloakMintScope(…).
      scope: scope || "openid",
      clientId,
      privateKeyPem,
      privateKeyKid,
      // Deprecated local/test escape hatch; live client-jwt needs private key.
      clientSecret: privateKeyPem
        ? undefined
        : idpClientSecretForKind(env, kind) || undefined,
    });
    keycloakClientsByKind.set(cacheKey, client);
  }
  return client;
}

/** Test-only: clear isolate Keycloak cache between cases. */
export function resetKeycloakClientCacheForTests(): void {
  keycloakClientsByKind.clear();
}

/** Minimal ExecutionContext surface used for waitUntil (Lead C DELETE). */
export type WorkerExecutionContext = {
  waitUntil(promise: Promise<unknown>): void;
};

export default {
  async fetch(
    request: Request,
    env: WorkerEnv,
    ctx?: WorkerExecutionContext,
  ): Promise<Response> {
    const requestId = crypto.randomUUID();
    const response = await handleFetch(request, env, requestId, ctx);
    if (response.status >= 500) {
      logWorkerDeployEvent("response_5xx", {
        requestId,
        versionId: workerVersionId(env),
        status: response.status,
      });
    }
    return attachWorkerDeployHeaders(response, env);
  },
};

async function handleFetch(
  request: Request,
  env: WorkerEnv,
  requestId: string,
  ctx?: WorkerExecutionContext,
): Promise<Response> {
  const url = new URL(request.url);

  if (url.pathname === "/healthz") {
    if (request.method !== "GET") {
      return textResponse("", 405, requestId, { Allow: "GET" });
    }
    const versionId = workerVersionId(env);
    return jsonResponse(
      {
        ...healthPayload(env),
        ...(versionId ? { worker_version: versionId } : {}),
      },
      200,
      requestId,
    );
  }

  // SealKeeper unauthenticated discovery on the paid host (not workers.dev
  // catalog risk — these paths are read-only price/ownership publish).
  if (
    url.pathname === WELL_KNOWN_X402_PATH ||
    url.pathname === OPENAPI_JSON_PATH
  ) {
    if (request.method !== "GET") {
      return textResponse("", 405, requestId, { Allow: "GET" });
    }
    const origin = originFromRequestUrl(request.url);
    if (url.pathname === WELL_KNOWN_X402_PATH) {
      return jsonResponse(
        buildWellKnownX402Document(env, origin),
        200,
        requestId,
      );
    }
    return jsonResponse(buildOpenApiDocument(env, origin), 200, requestId);
  }

  // workers.dev stays up for /healthz. Paid paths 404 there so a settle
  // cannot catalog that host. x402.rynocrypto.com is unchanged.
  if (paidRouteBlockedOnWorkersDev(request)) {
    return textResponse("Not Found", 404, requestId);
  }

  if (settleMode(env) === "cdp") {
    const cdpResponse = await handleCdpRequest(request, env, requestId);
    if (cdpResponse) {
      return cdpResponse;
    }
  }

  // Per-call MCP/agent sale (ADR). Stub settle → 404 on open; enabled
  // rows still 404 until CDP + Keycloak + session signing are armed in tests
  // or a future founder-approved arm path. SESSION_LEDGER records spent
  // paydigests (not product call caps); durable backend requires the binding.
  if (matchPaidSessionPath(url.pathname)) {
    const baseUrl = registryGatewayBaseUrl(env);
    const tokenUrl = keycloakTokenUrl(env);
    const signingKey = sessionSigningKey(env);
    const paymentSigningKey = paymentContextSigningKey(env);

    // Without allowlisted upstream + Keycloak token URL + session key +
    // payment-context signing key, keep fail-closed 404 (matches stub
    // default; no 402 leak / no unsigned-test forward for disabled ops).
    if (
      !baseUrl ||
      !tokenUrl ||
      !signingKey ||
      !paymentSigningKey ||
      settleMode(env) === "stub"
    ) {
      return textResponse("Not Found", 404, requestId);
    }

    try {
      // Durable store is fail-closed when configured but unreachable.
      // Free MCP methods never touch the store, so they stay unaffected.
      const { store } = resolveWorkerSessionStore(env);
      const enableBtcInsights = paidMcpBtcInsightsEnabled(env);
      const sessionSettle = paidMcpSessionSettleEnabled(env);
      // TA-345: settle-armed path requires Keycloak≠registry hostnames or a
      // REGISTRY_GATEWAY Fetcher binding. Mint-smoke (settle off) unchanged.
      if (
        sessionSettle &&
        !registryTransportIsolated({
          tokenUrl,
          registryBaseUrl: baseUrl,
          hasRegistryFetcher: hasRegistryGatewayFetcher(env),
        })
      ) {
        return textResponse("Not Found", 404, requestId);
      }
      // AppSec #89 L1: REGISTRY_GATEWAY only when settle armed (mint-smoke
      // keeps public fetch). Wrangler `service` name is the ops identity pin;
      // wrap also pins request host to allowlisted REGISTRY_GATEWAY_BASE_URL.
      const registryFetch = resolvePaidRegistryFetchImpl({
        sessionSettle,
        env,
        registryBaseUrl: baseUrl,
      });
      const forwarder = new RegistryGatewayForwarder({
        baseUrl,
        paymentAud: paymentContextAud(env),
        signingKey: paymentSigningKey,
        ...(registryFetch ? { fetchImpl: registryFetch } : {}),
        ...(ctx
          ? {
              scheduleBackground: (work: Promise<unknown>) => {
                ctx.waitUntil(work);
              },
            }
          : {}),
      });
      // Align overlaid row to Worker network; on mainnet pin per-call Exact to
      // MAINNET_PAID_MCP_SESSION_PRICE ($0.005 / 5000 atomic). Ping must stay
      // Exact-distinct ($0.001) when Path B is armed (Q4 C4 / Gate 2).
      const workerNetwork = resolveConfiguredNetwork(
        env,
      ).toLowerCase() as Caip2Network;
      const rows = withPaidRouteEnvOverrides(PAID_ROUTE_ROWS, {
        enableBtcInsights,
        ...(enableBtcInsights
          ? {
              network: workerNetwork,
              ...(workerNetwork === NETWORK_BASE_MAINNET
                ? { sessionPrice: MAINNET_PAID_MCP_SESSION_PRICE }
                : {}),
            }
          : {}),
      });
      // Gate 2: founder-armed CDP session settle when overlay + settle flag
      // + Path B secrets resolve (Sepolia or mainnet+MAINNET_OPT_IN). Else
      // challenge-only for mint smoke, or stub when overlay is off.
      let paymentGate = createStubPaymentGate();
      let onGrantCreated:
        | Parameters<typeof handlePaidSessionRequest>[2]["onGrantCreated"]
        | undefined;
      let onPaidUndelivered:
        | Parameters<typeof handlePaidSessionRequest>[2]["onPaidUndelivered"]
        | undefined;
      if (sessionSettle) {
        const resolved = resolveCdpConfig(env);
        if (!resolved.ok) {
          return textResponse("Not Found", 404, requestId);
        }
        paymentGate = createCdpSessionPaymentGate({
          config: resolved.config,
        });
        const entitlement = resolveEntitlementClientFromEnv(env, fetch);
        const resourceUrlFor = ({
          kind,
          slug,
        }: {
          kind: "mcp" | "agent";
          slug: string;
        }) => {
          const path = paidSessionResourcePath({ kind, slug });
          try {
            const parsed = new URL(request.url);
            parsed.pathname = path;
            parsed.search = "";
            parsed.hash = "";
            return parsed.toString();
          } catch {
            return `https://terrahash-x402.local${path}`;
          }
        };
        onGrantCreated = createSessionGrantEntitlementReporter({
          client: entitlement.client,
          // Flag on + incomplete intake → fail closed (not soft-skip).
          reportExpected: entitlement.kind !== "disabled",
          network: resolved.config.network,
          payTo: resolved.config.payToAddress,
          resourceUrlFor,
        });
        onPaidUndelivered = createPaidUndeliveredReporter({
          client: entitlement.client,
          reportExpected: entitlement.kind !== "disabled",
          network: resolved.config.network,
          payTo: resolved.config.payToAddress,
          resourceUrlFor,
        });
      } else if (enableBtcInsights) {
        paymentGate = createChallengeOnlyPaymentGate();
      }
      const response = await handlePaidSessionRequest(request, requestId, {
        rows,
        store,
        forwarder,
        idpFor: (kind, scope) => keycloakClientFor(env, kind, scope),
        paymentGate,
        sessionSigningKey: signingKey,
        // Overlay enablement must not proxy unpaid initialize/tools/list
        // to the private registry (AppSec TA-303). Local handshake answers
        // those methods; only tools/call stays payment-gated.
        allowFreeForward: !enableBtcInsights,
        mcpEventStreamChallengeReturns200:
          mcpEventStreamChallengeReturns200(env),
        ...(onGrantCreated ? { onGrantCreated } : {}),
        ...(onPaidUndelivered ? { onPaidUndelivered } : {}),
        ...(ctx
          ? {
              scheduleBackground: (work: Promise<unknown>) => {
                ctx.waitUntil(work);
              },
            }
          : {}),
      });
      if (response) {
        return response;
      }
    } catch (err) {
      if (err instanceof SessionStoreUnavailableError) {
        return jsonResponse(
          {
            error: "session_ledger_unavailable",
            message: "Fail closed: durable session ledger unreachable.",
          },
          503,
          requestId,
        );
      }
      return jsonResponse({ error: "service_unavailable" }, 503, requestId);
    }
  }

  // Payment and invoke paths stay closed in stub mode. Autopilot
  // edge-gateway owns /v1/invocations. MG Path A prices at the zone later.
  return textResponse("Not Found", 404, requestId);
}
