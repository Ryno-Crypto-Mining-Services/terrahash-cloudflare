/**
 * Keycloak client_credentials mint for registry Layer A scopes.
 *
 * Fixed clients: x402-worker-mcp | x402-worker-agent (kind selects which).
 * Prefer private_key_jwt: Worker mints a fresh RS256 client_assertion per
 * token request from X402_IDP_PRIVATE_KEY_{MCP|AGENT} (Keycloak 26
 * single-use jti). Static X402_IDP_CLIENT_ASSERTION replay is removed.
 * client_secret is deprecated for live client-jwt clients (needs
 * client_assertion_type) — kept only as a local/test escape hatch via
 * per-kind X402_IDP_CLIENT_SECRET_{MCP|AGENT} (no shared-secret fallback;
 * AppSec #55 Lead 1).
 * Token/issuer URLs are bindings (KEYCLOAK_TOKEN_URL / KEYCLOAK_ISSUER).
 * Do not hardcode realm hostnames. Local tests mock the token endpoint;
 * do not live-hit production IdP from CI.
 */

import { mintPrivateKeyJwtAssertion } from "./assertion";

export const KEYCLOAK_CLIENT_MCP = "x402-worker-mcp" as const;
export const KEYCLOAK_CLIENT_AGENT = "x402-worker-agent" as const;

/**
 * Optional Keycloak client scope whose audience mapper injects
 * `mcp-gateway-web` into the subject token `aud`. Registry auth-server
 * exchanges as that client; without it, OBO fails with
 * `obo_exchange_failed` / "client is not within the token audience".
 * Assigned optional (not default) on x402-worker-mcp|agent — must be
 * requested explicitly on client_credentials mint.
 */
export const MCP_GATEWAY_WEB_OBO_SUBJECT_SCOPE =
  "mcp-gateway-web-obo-subject" as const;

export const CLIENT_ASSERTION_TYPE_JWT_BEARER =
  "urn:ietf:params:oauth:client-assertion-type:jwt-bearer" as const;

export type KeycloakWorkerKind = "mcp" | "agent";

/**
 * Assemble the `scope` form field for Keycloak client_credentials mint.
 * Always includes `row.requiredScope` plus the OBO subject scope for both
 * mcp and agent (both forward through registry OBO). Does not seed or
 * request stock `mcp-servers-restricted/read|execute`.
 */
export function assembleKeycloakMintScope(
  requiredScope: string,
  kind: KeycloakWorkerKind,
): string {
  const path = requiredScope.trim();
  if (!path) {
    return path;
  }
  switch (kind) {
    case "mcp":
    case "agent": {
      const parts = path.split(/\s+/).filter((p) => p.length > 0);
      if (parts.includes(MCP_GATEWAY_WEB_OBO_SUBJECT_SCOPE)) {
        return parts.join(" ");
      }
      return `${parts.join(" ")} ${MCP_GATEWAY_WEB_OBO_SUBJECT_SCOPE}`;
    }
    default: {
      const _exhaustive: never = kind;
      throw new Error(`unsupported Keycloak kind: ${String(_exhaustive)}`);
    }
  }
}

export type KeycloakClientConfig = {
  tokenUrl: string;
  /** Audience for private_key_jwt (issuer preferred; token URL fallback). */
  issuer?: string;
  /** Override client id; defaults to x402-worker-{kind}. */
  clientId?: string;
  /**
   * Deprecated: client_secret for non-jwt clients / local mocks only.
   * Live Keycloak client-jwt clients reject secret-only POSTs.
   */
  clientSecret?: string;
  /** PKCS#8 PEM for per-request private_key_jwt mint. */
  privateKeyPem?: string;
  /** Optional JWKS kid embedded in assertion header. */
  privateKeyKid?: string;
  scope: string;
  kind: KeycloakWorkerKind;
  fetchImpl?: typeof fetch;
  nowMs?: () => number;
  /** Test hook: override jti generation for assertion mint. */
  assertionJti?: () => string;
};

export type KeycloakTokenResult =
  | { ok: true; accessToken: string; expiresAtMs: number }
  | { ok: false; reason: string };

type CacheEntry = {
  accessToken: string;
  expiresAtMs: number;
  scope: string;
  clientId: string;
};

/** Access-token expiry skew (ms) shared by cache peek and probe fallback. */
export const KEYCLOAK_TOKEN_SKEW_MS = 30_000;
const SKEW_MS = KEYCLOAK_TOKEN_SKEW_MS;

export function isUnexpiredAccessToken(
  expiresAtMs: number,
  nowMs: number = Date.now(),
): boolean {
  return expiresAtMs - SKEW_MS > nowMs;
}

export function defaultKeycloakClientId(kind: KeycloakWorkerKind): string {
  return kind === "mcp" ? KEYCLOAK_CLIENT_MCP : KEYCLOAK_CLIENT_AGENT;
}

export function isAllowedKeycloakTokenUrl(tokenUrl: string): boolean {
  try {
    const url = new URL(tokenUrl);
    if (url.username || url.password) {
      return false;
    }
    if (url.protocol === "https:") {
      return true;
    }
    if (url.protocol === "http:") {
      const host = url.hostname.toLowerCase();
      return (
        host === "127.0.0.1" ||
        host === "localhost" ||
        host === "::1" ||
        host.endsWith(".localhost")
      );
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Group → registry authz (AppSec #54 L3): upstream mcp-gateway-registry
 * `docs/scopes.md` + `docs/keycloak-agent-m2m.md` map Keycloak SA **groups**
 * (e.g. `mcp-servers-restricted`) via Mongo `mcp_scopes` `group_mappings` to
 * stock scopes `mcp-servers-restricted/read|execute` (all servers listed in
 * those docs) — **not** per-slug `mcp-servers-restricted/<path>` alone.
 * Token `groups` + `scope` are both consumed by auth_server KeycloakProvider.
 * Live claim shape for x402-worker-* remains UNVERIFIED until Elvis returns a
 * redacted token after client registration. Prefer path client scopes; drop
 * agent SA group until agent price rows exist.
 */
export const KEYCLOAK_SERVICE_ACCOUNT_GROUP_MAPPING_NOTE =
  "AppSec#54: upstream maps SA group mcp-servers-restricted → restricted/read|execute (all listed servers); path scopes are separate. Live x402-worker-* token claims still UNVERIFIED — confirm redacted sample after registration.";

export class KeycloakClientCredentials {
  private cache: CacheEntry | null = null;

  constructor(private readonly config: KeycloakClientConfig) {}

  clearCache(): void {
    this.cache = null;
  }

  clientId(): string {
    return (
      this.config.clientId?.trim() || defaultKeycloakClientId(this.config.kind)
    );
  }

  /**
   * Cache-only lookup — never hits the token URL. Used after a failed
   * `forceRefresh` so AppSec L1 can reuse an unexpired isolate entry without
   * adding a second mint during an IdP outage.
   */
  peekCachedAccessToken(
    scope: string = this.config.scope,
  ): KeycloakTokenResult {
    const now = (this.config.nowMs ?? Date.now)();
    const clientId = this.clientId();
    if (
      this.cache &&
      this.cache.scope === scope &&
      this.cache.clientId === clientId &&
      this.cache.expiresAtMs - SKEW_MS > now
    ) {
      return {
        ok: true,
        accessToken: this.cache.accessToken,
        expiresAtMs: this.cache.expiresAtMs,
      };
    }
    return { ok: false, reason: "keycloak_cache_miss" };
  }

  /**
   * Mint (or return cached) client_credentials access token.
   *
   * `forceRefresh: true` bypasses the isolate cache and always hits the token
   * URL. Gate 2 uses this immediately before same-host registry MCP prime:
   * Workers ignore outbound `Connection`/`Keep-Alive`, so a network mint is
   * the supported way to obtain a live subrequest path after CDP/intake idle
   * (docs: Connection headers are not used; Workers manage connections).
   */
  async getAccessToken(
    scope: string = this.config.scope,
    options?: { forceRefresh?: boolean },
  ): Promise<KeycloakTokenResult> {
    const now = (this.config.nowMs ?? Date.now)();
    const clientId = this.clientId();
    const forceRefresh = options?.forceRefresh === true;
    if (!forceRefresh) {
      const cached = this.peekCachedAccessToken(scope);
      if (cached.ok) {
        return cached;
      }
    }

    if (!isAllowedKeycloakTokenUrl(this.config.tokenUrl)) {
      return { ok: false, reason: "keycloak_token_url_not_allowlisted" };
    }
    if (!clientId) {
      return { ok: false, reason: "keycloak_client_id_missing" };
    }

    const body = new URLSearchParams();
    body.set("grant_type", "client_credentials");
    body.set("client_id", clientId);
    body.set("scope", scope);

    const privateKeyPem = this.config.privateKeyPem?.trim();
    if (privateKeyPem) {
      const audience =
        this.config.issuer?.trim() || this.config.tokenUrl.trim();
      const minted = await mintPrivateKeyJwtAssertion({
        clientId,
        audience,
        privateKeyPem,
        kid: this.config.privateKeyKid,
        nowMs: this.config.nowMs,
        jti: this.config.assertionJti,
      });
      if (!minted.ok) {
        return { ok: false, reason: minted.reason };
      }
      body.set("client_assertion_type", CLIENT_ASSERTION_TYPE_JWT_BEARER);
      body.set("client_assertion", minted.assertion);
    } else if (
      this.config.clientSecret &&
      this.config.clientSecret.length > 0
    ) {
      // Deprecated for live client-jwt Keycloak clients — local/tests only.
      body.set("client_secret", this.config.clientSecret);
    } else {
      return { ok: false, reason: "keycloak_client_credential_missing" };
    }

    const fetchImpl = this.config.fetchImpl ?? fetch;
    let response: Response;
    try {
      response = await fetchImpl(this.config.tokenUrl, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          accept: "application/json",
        },
        body: body.toString(),
        redirect: "manual",
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      return { ok: false, reason: "keycloak_token_request_failed" };
    }

    if (response.status < 200 || response.status >= 300) {
      return { ok: false, reason: "keycloak_token_http_error" };
    }

    let json: unknown;
    try {
      json = await response.json();
    } catch {
      return { ok: false, reason: "keycloak_token_invalid_json" };
    }
    if (json === null || typeof json !== "object") {
      return { ok: false, reason: "keycloak_token_invalid_json" };
    }
    const record = json as Record<string, unknown>;
    const accessToken = record.access_token;
    if (typeof accessToken !== "string" || accessToken.length === 0) {
      return { ok: false, reason: "keycloak_token_missing" };
    }
    const expiresIn =
      typeof record.expires_in === "number" && record.expires_in > 0
        ? record.expires_in
        : 300;
    const expiresAtMs = now + expiresIn * 1000;
    this.cache = { accessToken, expiresAtMs, scope, clientId };
    return { ok: true, accessToken, expiresAtMs };
  }
}
