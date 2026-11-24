/**
 * Keycloak client_credentials mint for registry Layer A scopes.
 *
 * Fixed clients: x402-worker-mcp | x402-worker-agent (kind selects which).
 * Prefer private_key_jwt (X402_IDP_CLIENT_ASSERTION); fall back to
 * client_secret (X402_IDP_CLIENT_SECRET) — binding names only.
 * Token/issuer URLs are bindings (KEYCLOAK_TOKEN_URL / KEYCLOAK_ISSUER).
 * Do not hardcode realm hostnames. Local tests mock the token endpoint;
 * do not live-hit production IdP from CI.
 */

export const KEYCLOAK_CLIENT_MCP = "x402-worker-mcp" as const;
export const KEYCLOAK_CLIENT_AGENT = "x402-worker-agent" as const;

export type KeycloakWorkerKind = "mcp" | "agent";

export type KeycloakClientConfig = {
  tokenUrl: string;
  /** Optional issuer URL for documentation / future JWT validation. */
  issuer?: string;
  /** Override client id; defaults to x402-worker-{kind}. */
  clientId?: string;
  clientSecret?: string;
  /** Pre-signed client_assertion JWT for private_key_jwt. */
  clientAssertion?: string;
  scope: string;
  kind: KeycloakWorkerKind;
  fetchImpl?: typeof fetch;
  nowMs?: () => number;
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

const SKEW_MS = 30_000;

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

  async getAccessToken(
    scope: string = this.config.scope,
  ): Promise<KeycloakTokenResult> {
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

    if (this.config.clientAssertion && this.config.clientAssertion.length > 0) {
      body.set(
        "client_assertion_type",
        "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
      );
      body.set("client_assertion", this.config.clientAssertion);
    } else if (
      this.config.clientSecret &&
      this.config.clientSecret.length > 0
    ) {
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
